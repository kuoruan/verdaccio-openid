import { defaultSecurity } from "@verdaccio/config";
import type { Config, PackageList, Security } from "@verdaccio/types";
import { boolean, mixed, object, Schema, string } from "yup";

import { plugin, pluginKey } from "@/constants";
import {
  defaultUsernameClaim,
  githubDefaultScope,
  githubForbiddenScopes,
  githubProviderHost,
  openidDefaultScope,
} from "./constants";
import { ProviderType } from "@/server/plugin/AuthProvider";
import {
  type DynamoConfig,
  type FileConfig,
  type InMemoryConfig,
  type MongoConfig,
  type RedisConfig,
  StoreType,
} from "@/server/store/Store";
import { isNonEmptyString, isObject, isPlainObject, isStringArray, isUndefined, mergeDeep } from "@/utils";

import {
  DynamoConfigSchema,
  DynamoStoreConfigHolder,
  FileConfigSchema,
  InMemoryConfigSchema,
  MongoConfigSchema,
  MongoStoreConfigHolder,
  RedisConfigSchema,
  RedisStoreConfigHolder,
} from "./Store";
import { getStoreFilePath, handleValidationError, resolveConfigValue, withTTL } from "./utils";

export interface ConfigHolder {
  providerHost: string;
  providerType?: ProviderType;
  configurationUri?: string;
  issuer?: string;
  authorizationEndpoint?: string;
  tokenEndpoint?: string;
  userinfoEndpoint?: string;
  jwksUri?: string;
  scope: string;
  clientId: string;
  clientSecret: string;
  usernameClaim: string;
  groupsClaim?: string;
  authorizedGroups: string | string[] | boolean;
  groupUsers?: Record<string, string[]>;
  storeType: StoreType;

  secret: string;
  security: Security;
  urlPrefix: string;
  packages: PackageList;

  keepPasswdLogin: boolean;
  loginButtonText: string;

  getStoreConfig(storeType: StoreType): any;
}

export interface OpenIDConfig {
  "provider-host": string;
  "provider-type"?: ProviderType;
  "configuration-uri"?: string;
  issuer?: string;
  "authorization-endpoint"?: string;
  "userinfo-endpoint"?: string;
  "token-endpoint"?: string;
  "jwks-uri"?: string;
  scope?: string;
  "client-id"?: string;
  "client-secret"?: string;
  "username-claim"?: string;
  "groups-claim"?: string;
  "store-type"?: StoreType;
  "store-config"?: Record<string, unknown> | string;
  "keep-passwd-login"?: boolean;
  "login-button-text"?: string;
  "authorized-groups"?: string | string[] | boolean;
  "group-users"?: string | Record<string, string[]>;
}

export default class ParsedPluginConfig implements ConfigHolder {
  constructor(
    private readonly config: OpenIDConfig,
    private readonly verdaccioConfig: Config,
  ) {}

  private getConfigValue<T>(key: keyof OpenIDConfig, schema: Schema): T {
    const valueOrEnvironmentName =
      this.config[key] ??
      this.verdaccioConfig.auth?.[pluginKey]?.[key] ??
      this.verdaccioConfig.middlewares?.[pluginKey]?.[key];

    const value = resolveConfigValue(valueOrEnvironmentName, `${plugin.name}-${key}`);

    try {
      schema.validateSync(value);
    } catch (error: any) {
      handleValidationError(error, key);
    }

    return value as T;
  }

  public get secret(): string {
    return this.verdaccioConfig.secret;
  }

  public get security(): Security {
    return mergeDeep(defaultSecurity, this.verdaccioConfig.security);
  }

  public get packages(): PackageList {
    return this.verdaccioConfig.packages ?? {};
  }

  public get urlPrefix(): string {
    return this.verdaccioConfig.url_prefix ?? "";
  }

  /**
   * The provider host.
   *
   * The GitHub flow accepts github.com or a GitHub Enterprise Server host; it
   * may be left out for github.com, while every other provider must state it.
   */
  public get providerHost(): string {
    const schema = string()
      .url()
      .matches(/^https?:\/\//);

    if (this.providerType === ProviderType.Github) {
      return this.getConfigValue<string | undefined>("provider-host", schema.optional()) ?? githubProviderHost;
    }

    return this.getConfigValue<string>("provider-host", schema.required());
  }

  public get providerType() {
    return this.getConfigValue<ProviderType | undefined>(
      "provider-type",
      string()
        .oneOf([ProviderType.Gitlab, ProviderType.Github] satisfies ProviderType[])
        .optional(),
    );
  }

  public get configurationUri() {
    return this.getConfigValue<string | undefined>("configuration-uri", string().url().optional());
  }

  public get issuer() {
    return this.getConfigValue<string | undefined>("issuer", string().url().optional());
  }

  public get authorizationEndpoint() {
    return this.getConfigValue<string | undefined>("authorization-endpoint", string().url().optional());
  }

  public get tokenEndpoint() {
    return this.getConfigValue<string | undefined>("token-endpoint", string().url().optional());
  }

  public get userinfoEndpoint() {
    return this.getConfigValue<string | undefined>("userinfo-endpoint", string().url().optional());
  }

  public get jwksUri() {
    return this.getConfigValue<string | undefined>("jwks-uri", string().url().optional());
  }

  /**
   * The scopes to ask the provider for.
   *
   * GitHub issues no ID token and no refresh token, so the default asks for the
   * team list instead, and a scope this flow cannot honour is rejected here
   * rather than failing half-way through a login.
   */
  public get scope(): string {
    if (this.providerType !== ProviderType.Github) {
      return this.getConfigValue<string | undefined>("scope", string().optional()) ?? openidDefaultScope;
    }

    const scope = this.getConfigValue<string | undefined>("scope", string().optional()) ?? githubDefaultScope;
    const rejected = scope.split(/\s+/).filter((scheme) => githubForbiddenScopes.includes(scheme));

    if (rejected.length > 0) {
      handleValidationError(new Error(`cannot request ${rejected.join(" or ")} from GitHub`), "scope");
    }

    return scope;
  }

  public get clientId() {
    return this.getConfigValue<string>("client-id", string().required());
  }

  public get clientSecret() {
    return this.getConfigValue<string>("client-secret", string().required());
  }

  public get usernameClaim() {
    return this.getConfigValue<string | undefined>("username-claim", string().optional()) ?? defaultUsernameClaim;
  }

  public get groupsClaim() {
    return this.getConfigValue<string | undefined>("groups-claim", string().optional());
  }

  public get authorizedGroups() {
    return (
      this.getConfigValue<string | string[] | boolean>(
        "authorized-groups",
        mixed()
          .test({
            name: "is-string-array-or-boolean",
            skipAbsent: true,
            message: "must be a string, string[] or a boolean",
            test: (value) => isStringArray(value) || typeof value === "string" || typeof value === "boolean",
          })
          .optional(),
      ) ?? false
    );
  }

  public get groupUsers() {
    return this.getConfigValue<Record<string, string[]> | undefined>(
      "group-users",
      object()
        .test({
          name: "is-record-of-string-arrays",
          skipAbsent: true,
          message: "must be a Record<string, string[]>",
          test: (value) => {
            if (!isPlainObject(value)) {
              return false;
            }
            return Object.values(value).every((item) => isStringArray(item));
          },
        })
        .optional(),
    );
  }

  public get storeType() {
    return (
      this.getConfigValue<StoreType>(
        "store-type",
        string()
          .oneOf([
            StoreType.InMemory,
            StoreType.Redis,
            StoreType.File,
            StoreType.DynamoDB,
            StoreType.MongoDB,
          ] satisfies StoreType[])
          .optional(),
      ) ?? StoreType.InMemory
    );
  }

  public getStoreConfig(storeType: StoreType) {
    const configKey: keyof OpenIDConfig = "store-config";

    switch (storeType) {
      case StoreType.InMemory: {
        const storeConfig = this.getConfigValue<InMemoryConfig | undefined>(configKey, InMemoryConfigSchema.optional());

        if (isUndefined(storeConfig)) return;

        return withTTL(storeConfig) satisfies InMemoryConfig;
      }

      case StoreType.Redis: {
        const storeConfig = this.getConfigValue<RedisConfig | string | undefined>(
          configKey,
          mixed().test({
            name: "is-redis-config-or-redis-url",
            message: "must be a valid RedisConfig object or a string",
            test: (value) => {
              if (isUndefined(value)) return true;
              if (isNonEmptyString(value)) {
                return string()
                  .matches(/^rediss?:\/\//)
                  .isValidSync(value);
              }
              if (isObject(value)) {
                return RedisConfigSchema.isValidSync(value);
              }
              return false;
            },
          }),
        );

        if (isUndefined(storeConfig)) return;

        if (typeof storeConfig === "string") {
          return storeConfig;
        }

        const configHolder = new RedisStoreConfigHolder(storeConfig, configKey);

        return {
          ...withTTL(storeConfig),
          username: configHolder.username,
          password: configHolder.password,
        } satisfies RedisConfig;
      }

      case StoreType.File: {
        const config = this.getConfigValue<FileConfig>(
          configKey,
          mixed().test({
            name: "is-file-config-or-string",
            message: "must be a valid FileConfig object or a string",
            test: (value) => {
              if (isNonEmptyString(value)) {
                return true;
              }
              if (isObject(value)) {
                return FileConfigSchema.isValidSync(value);
              }
              return false;
            },
          }),
        );

        const configPath = this.verdaccioConfig.configPath ?? this.verdaccioConfig.self_path;

        if (typeof config === "string") {
          return getStoreFilePath(configPath, config);
        }

        return {
          ...withTTL(config),
          dir: getStoreFilePath(configPath, config.dir),
        } satisfies FileConfig;
      }

      case StoreType.DynamoDB: {
        const storeConfig = this.getConfigValue<DynamoConfig>(
          configKey,
          mixed().test({
            name: "is-dynamo-config",
            message: "must be a valid DynamoConfig object",
            test: (value) => {
              if (isObject(value)) {
                return DynamoConfigSchema.isValidSync(value);
              }
              return false;
            },
          }),
        );

        if (isUndefined(storeConfig)) return;

        const configHolder = new DynamoStoreConfigHolder(storeConfig, configKey);

        return {
          ...withTTL(storeConfig),
          tableName: configHolder.tableName,
          region: configHolder.region,
          partitionKey: configHolder.partitionKey,
        } satisfies DynamoConfig;
      }

      case StoreType.MongoDB: {
        const storeConfig = this.getConfigValue<MongoConfig | string | undefined>(
          configKey,
          mixed().test({
            name: "is-mongo-config-or-mongo-uri",
            message: "must be a valid MongoConfig object or a MongoDB connection string",
            test: (value) => {
              if (isUndefined(value)) return true;
              if (isNonEmptyString(value)) {
                return string()
                  .matches(/^mongodb(\+srv)?:\/\//)
                  .isValidSync(value);
              }
              if (isObject(value)) {
                return MongoConfigSchema.isValidSync(value);
              }
              return false;
            },
          }),
        );

        // A bare connection string is shorthand for `{ uri }`; with no
        // store-config at all, `uri` must come from its environment variable.
        const objectConfig: MongoConfig =
          typeof storeConfig === "string" ? { uri: storeConfig } : (storeConfig ?? ({} as MongoConfig));

        const configHolder = new MongoStoreConfigHolder(objectConfig, configKey);

        return {
          ...withTTL(objectConfig),
          uri: configHolder.uri,
          database: configHolder.database,
          collection: configHolder.collection,
        } satisfies MongoConfig;
      }

      default: {
        handleValidationError(new Error(`Unsupported store type: ${String(storeType)}`), "store-type");
      }
    }
  }

  public get keepPasswdLogin(): boolean {
    return (
      this.getConfigValue<boolean | undefined>("keep-passwd-login", boolean().optional()) ??
      !!this.verdaccioConfig.auth?.htpasswd?.file
    );
  }

  public get loginButtonText(): string {
    return (
      this.getConfigValue<string | undefined>("login-button-text", string().optional()) ?? "Login with OpenID Connect"
    );
  }
}
