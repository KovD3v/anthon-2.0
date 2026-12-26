/**
 * Browser stand-in for `zod/v3` (see next.config.ts).
 *
 * `@ai-sdk/provider-utils` imports Zod 3 only for this enum, to convert Zod 3
 * schemas to JSON Schema. The app uses Zod 4, so the browser shipped a second
 * Zod (about 14 KB gzipped) for nothing. The values match the real enum;
 * `ai-sdk-browser-stubs.test.ts` checks that against the installed package.
 */
const kinds = [
  "ZodString",
  "ZodNumber",
  "ZodNaN",
  "ZodBigInt",
  "ZodBoolean",
  "ZodDate",
  "ZodSymbol",
  "ZodUndefined",
  "ZodNull",
  "ZodAny",
  "ZodUnknown",
  "ZodNever",
  "ZodVoid",
  "ZodArray",
  "ZodObject",
  "ZodUnion",
  "ZodDiscriminatedUnion",
  "ZodIntersection",
  "ZodTuple",
  "ZodRecord",
  "ZodMap",
  "ZodSet",
  "ZodFunction",
  "ZodLazy",
  "ZodLiteral",
  "ZodEnum",
  "ZodEffects",
  "ZodNativeEnum",
  "ZodOptional",
  "ZodNullable",
  "ZodDefault",
  "ZodCatch",
  "ZodPromise",
  "ZodBranded",
  "ZodPipeline",
  "ZodReadonly",
] as const;

export const ZodFirstPartyTypeKind = Object.fromEntries(
  kinds.map((kind) => [kind, kind]),
) as { readonly [Kind in (typeof kinds)[number]]: Kind };
