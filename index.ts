import {
  CallHandler,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  InternalServerErrorException,
  NestInterceptor,
  Type,
} from '@nestjs/common';
import {
  APP_INTERCEPTOR,
  ContextId,
  ContextIdFactory,
  ModuleRef,
} from '@nestjs/core';
import { GqlContextType, GqlExecutionContext } from '@nestjs/graphql';
import DataLoader from 'dataloader';
import type { Observable } from 'rxjs';

export type DataLoaderBatchFunction<ID, Type> = DataLoader.BatchLoadFn<
  ID,
  Type
>;

/**
 * This interface will be used to generate the initial data loader.
 * The concrete implementation should be added as a provider to your module.
 */
export interface NestDataLoader<ID, Type> {
  /**
   * Should return a new instance of dataloader each time
   */
  getBatchFunction(): DataLoaderBatchFunction<ID, Type>;
}

/**
 * Context key where get loader function will be stored.
 * This class should be added to your module providers like so:
 * {
 *     provide: APP_INTERCEPTOR,
 *     useClass: DataLoaderInterceptor,
 * },
 */
export const NEST_LOADER_CONTEXT_KEY: string = 'NEST_LOADER_CONTEXT_KEY';

/**
 * Stored in the GraphQL context under `NEST_LOADER_CONTEXT_KEY` for each request.
 */
export interface NestLoaderContext {
  contextId: ContextId;
  getLoader<ID, T>(
    type: Type<NestDataLoader<ID, T>>,
  ): Promise<DataLoader<ID, T>>;
}

const createLoaderContext = (moduleRef: ModuleRef): NestLoaderContext => {
  const contextId = ContextIdFactory.create();
  const loaders = new Map<Type<unknown>, Promise<DataLoader<any, any>>>();

  const createLoader = async <ID, T>(
    type: Type<NestDataLoader<ID, T>>,
  ): Promise<DataLoader<ID, T>> => {
    let dataLoaderImplementation: NestDataLoader<ID, T>;
    try {
      dataLoaderImplementation = await moduleRef.resolve(type, contextId, {
        strict: false,
      });
    } catch (e) {
      throw new InternalServerErrorException(
        `The loader ${type.name} is not provided`,
        { cause: e },
      );
    }
    return new DataLoader(dataLoaderImplementation.getBatchFunction());
  };

  return {
    contextId,
    getLoader: <ID, T>(
      type: Type<NestDataLoader<ID, T>>,
    ): Promise<DataLoader<ID, T>> => {
      let loader = loaders.get(type);
      if (loader === undefined) {
        loader = createLoader(type);
        loaders.set(type, loader);
      }
      return loader;
    },
  };
};

@Injectable()
export class DataLoaderInterceptor implements NestInterceptor {
  constructor(private readonly moduleRef: ModuleRef) {}
  /**
   * @inheritdoc
   */
  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType<GqlContextType>() === 'graphql') {
      const ctx = GqlExecutionContext.create(context).getContext();
      ctx[NEST_LOADER_CONTEXT_KEY] ??= createLoaderContext(this.moduleRef);
    }
    return next.handle();
  }
}

/**
 * The decorator to be used within your graphql method.
 */
export const Loader = createParamDecorator(
  (
    data: Type<NestDataLoader<any, any>>,
    context: ExecutionContext,
  ): Promise<DataLoader<any, any>> => {
    const ctx = GqlExecutionContext.create(context).getContext();
    const loaderContext: NestLoaderContext | undefined =
      ctx[NEST_LOADER_CONTEXT_KEY];
    if (loaderContext === undefined) {
      throw new InternalServerErrorException(
        `You should provide interceptor ${DataLoaderInterceptor.name} globally with ${APP_INTERCEPTOR}`,
      );
    }
    return loaderContext.getLoader(data);
  },
);

/**
 * Utility function that orders the results of the data loader to match the keys,
 * as DataLoader requires. Keys without a matching item get `undefined`.
 */
export const sortDataLoaderResultsByKey = <
  T extends Record<string | number | symbol, any>,
>(
  keys: readonly string[],
  items: T[],
  key: keyof T,
): T[] => {
  const keyToItemMap = new Map<string, T>();
  items.forEach((item) => keyToItemMap.set(item[key], item));
  return keys.map((id) => keyToItemMap.get(id) as T);
};
