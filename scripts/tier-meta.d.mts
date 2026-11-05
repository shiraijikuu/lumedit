// scripts/tier-meta.mjs 的类型声明，供 vite.config.ts 直接读取版本与 build 号。
export type Tier = 'ai' | 'basic';

export interface TierMeta {
  version: string;
  build: number;
  config: string;
}

export declare const TIER_META: Record<Tier, Readonly<TierMeta>>;

export declare function resolveTier(
  argv?: string[],
  env?: Record<string, string | undefined>,
  fallback?: Tier,
): Tier;

export declare function requiredReleaseAssetPaths(root: string, tier: Tier): string[];

export declare function releaseAssetPaths(root: string, tier: Tier): string[];
