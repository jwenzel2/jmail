import { z } from 'zod';

type Unwrapped<T> =
  T extends z.ZodDefault<infer Inner> ? Inner : T extends z.ZodPrefault<infer Inner> ? Inner : T;

/**
 * Like `schema.partial()`, but drops field defaults (and prefaults) so a key the client leaves out
 * stays absent. Zod 4's `.partial()` keeps defaults and applies them to missing
 * keys, which would make a partial update overwrite stored values with defaults.
 */
export function patchSchema<Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) {
  const shape: Record<string, z.ZodType> = {};
  for (const [key, field] of Object.entries(schema.shape) as [string, z.ZodType][]) {
    const inner =
      field instanceof z.ZodDefault || field instanceof z.ZodPrefault
        ? (field.unwrap() as z.ZodType)
        : field;
    shape[key] = inner.optional();
  }
  return z.object(shape) as unknown as z.ZodObject<{
    [K in keyof Shape]: z.ZodOptional<Unwrapped<Shape[K]>>;
  }>;
}
