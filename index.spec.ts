import "reflect-metadata";
import {
  CallHandler,
  ExecutionContext,
  InternalServerErrorException,
} from "@nestjs/common";
import { ROUTE_ARGS_METADATA } from "@nestjs/common/constants";
import { ModuleRef } from "@nestjs/core";
import { ExecutionContextHost } from "@nestjs/core/helpers/execution-context-host";
import DataLoader from "dataloader";
import { of } from "rxjs";
import {
  DataLoaderInterceptor,
  Loader,
  NEST_LOADER_CONTEXT_KEY,
  NestDataLoader,
  sortDataLoaderResultsByKey,
} from "./index";

class DoubleLoader implements NestDataLoader<number, number> {
  getBatchFunction() {
    return async (keys: readonly number[]) => keys.map((key) => key * 2);
  }
}

class MissingLoader implements NestDataLoader<number, number> {
  getBatchFunction() {
    return async (keys: readonly number[]) => [...keys];
  }
}

type LoaderFactory = (
  data: unknown,
  context: ExecutionContext,
) => Promise<DataLoader<number, number>>;

const loaderFactory = (): LoaderFactory => {
  class Resolver {
    resolve(@Loader(DoubleLoader) _loader: unknown) {}
  }
  const args = Reflect.getMetadata(ROUTE_ARGS_METADATA, Resolver, "resolve");
  return args[Object.keys(args)[0]].factory;
};

const graphqlContext = (ctx: object): ExecutionContext => {
  const host = new ExecutionContextHost([{}, {}, ctx, {}]);
  host.setType("graphql");
  return host;
};

describe("index.spec.ts", () => {
  describe("DataLoaderInterceptor and Loader", () => {
    const next: CallHandler = { handle: () => of("result") };
    const getLoader = loaderFactory();
    let resolve: jest.Mock;
    let interceptor: DataLoaderInterceptor;

    beforeEach(() => {
      resolve = jest.fn((type: unknown) =>
        type === DoubleLoader
          ? Promise.resolve(new DoubleLoader())
          : Promise.reject(new Error("not found")),
      );
      interceptor = new DataLoaderInterceptor({
        resolve,
      } as unknown as ModuleRef);
    });

    it("should attach the loader context once per request", () => {
      const ctx: Record<string, unknown> = {};

      interceptor.intercept(graphqlContext(ctx), next);
      const first = ctx[NEST_LOADER_CONTEXT_KEY];
      interceptor.intercept(graphqlContext(ctx), next);

      expect(first).toBeDefined();
      expect(ctx[NEST_LOADER_CONTEXT_KEY]).toBe(first);
    });

    it("should leave non-GraphQL requests untouched", () => {
      const req = {};
      const res = {};
      const nextFn = () => undefined;

      interceptor.intercept(new ExecutionContextHost([req, res, nextFn]), next);

      expect(req).toEqual({});
      expect(res).toEqual({});
      expect(nextFn).not.toHaveProperty(NEST_LOADER_CONTEXT_KEY);
    });

    it("should share one DataLoader per loader class within a request", async () => {
      const ctx = {};
      interceptor.intercept(graphqlContext(ctx), next);

      const a = await getLoader(DoubleLoader, graphqlContext(ctx));
      const b = await getLoader(DoubleLoader, graphqlContext(ctx));

      expect(a).toBeInstanceOf(DataLoader);
      expect(b).toBe(a);
      await expect(a.load(21)).resolves.toBe(42);
      expect(resolve).toHaveBeenCalledTimes(1);
    });

    it("should not store loaders on the context under the class source", async () => {
      const ctx = {};
      interceptor.intercept(graphqlContext(ctx), next);

      await getLoader(DoubleLoader, graphqlContext(ctx));

      expect(Object.keys(ctx)).toEqual([NEST_LOADER_CONTEXT_KEY]);
    });

    it("should create a separate DataLoader for each request", async () => {
      const first = {};
      const second = {};
      interceptor.intercept(graphqlContext(first), next);
      interceptor.intercept(graphqlContext(second), next);

      const a = await getLoader(DoubleLoader, graphqlContext(first));
      const b = await getLoader(DoubleLoader, graphqlContext(second));

      expect(b).not.toBe(a);
    });

    it("should reject with a clear error when the loader is not provided", async () => {
      const ctx = {};
      interceptor.intercept(graphqlContext(ctx), next);

      const result = getLoader(MissingLoader, graphqlContext(ctx));

      await expect(result).rejects.toBeInstanceOf(
        InternalServerErrorException,
      );
      await expect(result).rejects.toThrow(
        "The loader MissingLoader is not provided",
      );
    });

    it("should fail when the interceptor is not registered", () => {
      expect(() => getLoader(DoubleLoader, graphqlContext({}))).toThrow(
        /You should provide interceptor DataLoaderInterceptor/,
      );
    });
  });

  describe("sortDataLoaderResultsByKey", () => {
    it("should sort the results of the data loader by the key", () => {
      const keys = ["1", "2", "3"];
      const items = [{ id: "2" }, { id: "1" }, { id: "3" }];
      const key = "id";
      const result = sortDataLoaderResultsByKey(keys, items, key);
      expect(result).toEqual([{ id: "1" }, { id: "2" }, { id: "3" }]);
    });

    it("should keep the order of the keys", () => {
      const keys = ["b", "c", "a"];
      const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
      const result = sortDataLoaderResultsByKey(keys, items, "id");
      expect(result).toEqual([{ id: "b" }, { id: "c" }, { id: "a" }]);
    });

    it("should return undefined for keys without an item", () => {
      const keys = ["1", "2", "3"];
      const items = [{ id: "3" }, { id: "1" }];
      const result = sortDataLoaderResultsByKey(keys, items, "id");
      expect(result).toEqual([{ id: "1" }, undefined, { id: "3" }]);
    });
  });
});
