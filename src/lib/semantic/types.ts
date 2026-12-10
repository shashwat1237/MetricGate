import { z } from "zod";

export const SemanticDimensionSchema = z.object({
  sqlCol: z.string().min(1),
  type: z.enum(["string", "date", "number"]),
  description: z.string().min(1),
});

export const SemanticMeasureSchema = z.object({
  agg: z.enum(["sum", "count", "count_distinct", "avg"]),
  sqlCol: z.string().min(1),
  filterSql: z.string().min(1).optional(),
  unit: z.enum(["usd", "count", "percent"]),
  scaleDivisor: z.number().positive().optional(),
  description: z.string().min(1),
});

export const SemanticModelSchema = z.object({
  name: z.string().min(1),
  sqlTable: z.string().min(1),
  primaryKey: z.string().min(1),
  idempotencyKey: z.string().min(1).optional(),
  timestampCol: z.string().min(1),
  eventTimeCol: z.string().min(1).optional(),
  freshnessSlaHours: z.number().positive().default(24),
  dimensions: z.record(z.string(), SemanticDimensionSchema),
  measures: z.record(z.string(), SemanticMeasureSchema),
});

export const DerivedMeasureSchema = z.object({
  expression: z.string().min(1),
  dependsOn: z.array(z.string().min(1)).min(1),
  unit: z.enum(["usd", "count", "percent"]),
  description: z.string().min(1),
});

export const JoinEdgeSchema = z.object({
  fromModel: z.string().min(1),
  toModel: z.string().min(1),
  fromCol: z.string().min(1),
  toCol: z.string().min(1),
  cardinality: z.enum(["many_to_one", "one_to_many", "one_to_one"]),
});

export const SemanticSchemaDef = z.object({
  models: z.record(z.string(), SemanticModelSchema),
  derivedMeasures: z.record(z.string(), DerivedMeasureSchema),
  joinGraph: z.array(JoinEdgeSchema),
});

export type SemanticDimension = z.infer<typeof SemanticDimensionSchema>;
export type SemanticMeasure = z.infer<typeof SemanticMeasureSchema>;
export type SemanticModel = z.infer<typeof SemanticModelSchema>;
export type DerivedMeasure = z.infer<typeof DerivedMeasureSchema>;
export type JoinEdge = z.infer<typeof JoinEdgeSchema>;
export type SemanticSchema = z.infer<typeof SemanticSchemaDef>;

export const DateRangePresetSchema = z.enum([
  "last_month",
  "this_month",
  "mom_comparison",
  "last_90_days",
  "last_6_months",
  "all_time",
]);

export const SemanticQueryFilterSchema = z.object({
  field: z.string().min(1),
  op: z.enum(["=", "!=", "in", ">", "<", ">=", "<="]),
  value: z.union([z.string(), z.number(), z.array(z.string())]),
});

export const SemanticQueryPlanSchema = z.object({
  measures: z.array(z.string().min(1)).min(1).max(6),
  dimensions: z.array(z.string().min(1)).max(4).default([]),
  timeGrain: z.enum(["day", "week", "month", "quarter"]).nullable().default(null),
  dateRange: z
    .object({
      preset: DateRangePresetSchema.default("last_month"),
      start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    })
    .default({ preset: "last_month" }),
  filters: z.array(SemanticQueryFilterSchema).default([]),
  comparePriorPeriod: z.boolean().default(false),
  orderBy: z
    .object({
      field: z.string().min(1),
      direction: z.enum(["asc", "desc"]).default("desc"),
    })
    .optional(),
  limit: z.number().int().min(1).max(500).default(100),
});

export type SemanticQueryPlan = z.infer<typeof SemanticQueryPlanSchema>;
export type SemanticQueryFilter = z.infer<typeof SemanticQueryFilterSchema>;
export type DateRangePreset = z.infer<typeof DateRangePresetSchema>;

export const SabotageFlagsSchema = z.object({
  chasmTrap: z.boolean().default(false),
  duplicateWebhook: z.boolean().default(false),
  staleEtl: z.boolean().default(false),
});

export type SabotageFlags = z.infer<typeof SabotageFlagsSchema>;

export class SemanticCompilationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SemanticCompilationError";
  }
}

export class FanOutUnsafeJoinError extends SemanticCompilationError {
  constructor(message: string) {
    super(message);
    this.name = "FanOutUnsafeJoinError";
  }
}
