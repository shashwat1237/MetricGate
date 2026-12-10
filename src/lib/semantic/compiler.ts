import { assertSafeReadOnlySql } from "./ast-guard";
import {
  FanOutUnsafeJoinError,
  SemanticCompilationError,
  type DateRangePreset,
  type JoinEdge,
  type SemanticMeasure,
  type SemanticModel,
  type SemanticQueryPlan,
  type SemanticSchema,
} from "./types";

export interface ResolvedDimension {
  key: string; // e.g. "subscriptions.plan_tier"
  alias: string; // e.g. "plan_tier"
  modelName: string;
  sqlCol: string;
  type: "string" | "date" | "number";
}

export interface ResolvedBaseMeasure {
  alias: string; // e.g. "gross_billed_usd"
  modelName: string;
  measureName: string;
  def: SemanticMeasure;
  requestedDirectly: boolean;
}

export interface ResolvedDerivedMeasure {
  alias: string;
  expression: string;
  dependsOn: Array<{ modelName: string; measureName: string }>;
  unit: "usd" | "count" | "percent";
}

export interface JoinPlan {
  factModel: string;
  edges: JoinEdge[];
}

export interface DateRangeBounds {
  start: Date | null;
  end: Date | null;
}

export interface CompileOptions {
  ungroupedControl?: boolean;
  deduplicateKeys?: boolean;
  now?: Date;
}

export interface CompiledSemanticQuery {
  sql: string;
  params: Array<string | number>;
  touchedModels: string[];
  joinPlans: JoinPlan[];
  resolvedMeasures: {
    base: ResolvedBaseMeasure[];
    derived: ResolvedDerivedMeasure[];
  };
  resolvedDimensions: ResolvedDimension[];
  dateRangeBounds: DateRangeBounds;
}

function validateSqlIdentifier(name: string, label: string): void {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/.test(name)) {
    throw new SemanticCompilationError(`Invalid SQL identifier for ${label}: '${name}'`);
  }
}

export function resolveDateRangeBounds(
  dateRange: { preset: DateRangePreset; start?: string; end?: string },
  comparePriorPeriod: boolean,
  now: Date = new Date()
): DateRangeBounds {
  if (dateRange.start || dateRange.end) {
    const start = dateRange.start ? new Date(`${dateRange.start}T00:00:00.000Z`) : null;
    let end: Date | null = null;
    if (dateRange.end) {
      const parsedEnd = new Date(`${dateRange.end}T00:00:00.000Z`);
      end = new Date(parsedEnd.getTime() + 24 * 60 * 60 * 1000);
    }
    return { start, end };
  }

  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();

  switch (dateRange.preset) {
    case "last_month": {
      const startMonthOffset = comparePriorPeriod ? m - 2 : m - 1;
      return {
        start: new Date(Date.UTC(y, startMonthOffset, 1)),
        end: new Date(Date.UTC(y, m, 1)),
      };
    }
    case "this_month": {
      const startMonthOffset = comparePriorPeriod ? m - 1 : m;
      return {
        start: new Date(Date.UTC(y, startMonthOffset, 1)),
        end: new Date(Date.UTC(y, m + 1, 1)),
      };
    }
    case "mom_comparison": {
      return {
        start: new Date(Date.UTC(y, m - 1, 1)),
        end: new Date(Date.UTC(y, m + 1, 1)),
      };
    }
    case "last_90_days": {
      const end = new Date(Date.UTC(y, m, d + 1));
      const start = new Date(end.getTime() - 90 * 24 * 60 * 60 * 1000);
      return { start, end };
    }
    case "last_6_months": {
      return {
        start: new Date(Date.UTC(y, m - 6, 1)),
        end: new Date(Date.UTC(y, m + 1, 1)),
      };
    }
    case "all_time": {
      return { start: null, end: null };
    }
  }
}

function resolveDimensionField(
  field: string,
  schema: SemanticSchema
): ResolvedDimension {
  if (field.includes(".")) {
    const [modelName, dimName] = field.split(".");
    const model = modelName ? schema.models[modelName] : undefined;
    const dim = model && dimName ? model.dimensions[dimName] : undefined;
    if (!model || !dim || !modelName || !dimName) {
      throw new SemanticCompilationError(`Unknown dimension: '${field}'`);
    }
    validateSqlIdentifier(dim.sqlCol, field);
    return {
      key: `${modelName}.${dimName}`,
      alias: dimName,
      modelName,
      sqlCol: dim.sqlCol,
      type: dim.type,
    };
  }

  const matches: ResolvedDimension[] = [];
  for (const [modelName, model] of Object.entries(schema.models)) {
    const dim = model.dimensions[field];
    if (dim) {
      validateSqlIdentifier(dim.sqlCol, `${modelName}.${field}`);
      matches.push({
        key: `${modelName}.${field}`,
        alias: field,
        modelName,
        sqlCol: dim.sqlCol,
        type: dim.type,
      });
    }
  }

  if (matches.length === 0) {
    throw new SemanticCompilationError(`Unknown dimension: '${field}'`);
  }
  if (matches.length > 1) {
    throw new SemanticCompilationError(
      `Ambiguous dimension '${field}'; qualify as model.${field}`
    );
  }
  return matches[0]!;
}

function resolveBaseMeasureRef(
  measureRef: string,
  schema: SemanticSchema
): { modelName: string; measureName: string; def: SemanticMeasure } {
  if (measureRef.includes(".")) {
    const [modelName, measureName] = measureRef.split(".");
    const model = modelName ? schema.models[modelName] : undefined;
    const def = model && measureName ? model.measures[measureName] : undefined;
    if (!model || !def || !modelName || !measureName) {
      throw new SemanticCompilationError(`Unknown measure: '${measureRef}'`);
    }
    validateSqlIdentifier(def.sqlCol, measureRef);
    return { modelName, measureName, def };
  }

  const matches: Array<{ modelName: string; measureName: string; def: SemanticMeasure }> = [];
  for (const [modelName, model] of Object.entries(schema.models)) {
    const def = model.measures[measureRef];
    if (def) {
      validateSqlIdentifier(def.sqlCol, `${modelName}.${measureRef}`);
      matches.push({ modelName, measureName: measureRef, def });
    }
  }

  if (matches.length === 0) {
    throw new SemanticCompilationError(`Unknown measure: '${measureRef}'`);
  }
  if (matches.length > 1) {
    throw new SemanticCompilationError(
      `Ambiguous measure '${measureRef}'; qualify as model.${measureRef}`
    );
  }
  return matches[0]!;
}

export function findSafeJoinPath(
  fromModel: string,
  toModel: string,
  joinGraph: JoinEdge[]
): JoinEdge[] {
  if (fromModel === toModel) {
    return [];
  }

  const queue: Array<{ model: string; path: JoinEdge[] }> = [
    { model: fromModel, path: [] },
  ];
  const visited = new Set<string>([fromModel]);

  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of joinGraph) {
      let nextModel: string | null = null;
      let orientedEdge: JoinEdge | null = null;

      if (
        edge.fromModel === current.model &&
        (edge.cardinality === "many_to_one" || edge.cardinality === "one_to_one")
      ) {
        nextModel = edge.toModel;
        orientedEdge = edge;
      } else if (edge.toModel === current.model && edge.cardinality === "one_to_one") {
        nextModel = edge.fromModel;
        orientedEdge = {
          fromModel: edge.toModel,
          toModel: edge.fromModel,
          fromCol: edge.toCol,
          toCol: edge.fromCol,
          cardinality: "one_to_one",
        };
      }

      if (!nextModel || !orientedEdge || visited.has(nextModel)) {
        continue;
      }

      const nextPath = [...current.path, orientedEdge];
      if (nextModel === toModel) {
        return nextPath;
      }
      visited.add(nextModel);
      queue.push({ model: nextModel, path: nextPath });
    }
  }

  throw new FanOutUnsafeJoinError(
    `No fan-out-safe (many_to_one / one_to_one) join path from '${fromModel}' to '${toModel}'. Refusing 1:N join.`
  );
}

function qualifyFilterSql(
  filterSql: string,
  model: SemanticModel,
  baseAlias: string
): string {
  // Replace bare column identifiers outside single-quoted string literals
  const knownColumns = new Set<string>([
    model.primaryKey,
    model.timestampCol,
    ...(model.eventTimeCol ? [model.eventTimeCol] : []),
    ...(model.idempotencyKey ? [model.idempotencyKey] : []),
    ...Object.values(model.dimensions).map((d) => d.sqlCol),
    ...Object.values(model.measures).map((m) => m.sqlCol),
  ]);

  const segments = filterSql.split(/('(?:[^'\\]|\\.)*')/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) {
        return seg; // Keep string literal intact
      }
      return seg.replace(/(?<![.\w])([a-zA-Z_][a-zA-Z0-9_]*)(?![.\w(])/g, (match) => {
        if (knownColumns.has(match)) {
          return `${baseAlias}.${match}`;
        }
        return match;
      });
    })
    .join("");
}

function buildMeasureExpression(
  measure: SemanticMeasure,
  model: SemanticModel,
  baseAlias: string
): string {
  const colRef = `${baseAlias}.${measure.sqlCol}`;
  const qualifiedFilter = measure.filterSql
    ? qualifyFilterSql(measure.filterSql, model, baseAlias)
    : null;

  let aggExpr: string;
  switch (measure.agg) {
    case "sum": {
      const inner = qualifiedFilter
        ? `CASE WHEN ${qualifiedFilter} THEN ${colRef} ELSE 0 END`
        : colRef;
      aggExpr = `COALESCE(SUM(${inner}), 0)`;
      break;
    }
    case "count": {
      const inner = qualifiedFilter
        ? `CASE WHEN ${qualifiedFilter} THEN ${colRef} ELSE NULL END`
        : colRef;
      aggExpr = `COUNT(${inner})`;
      break;
    }
    case "count_distinct": {
      const inner = qualifiedFilter
        ? `CASE WHEN ${qualifiedFilter} THEN ${colRef} ELSE NULL END`
        : colRef;
      aggExpr = `COUNT(DISTINCT ${inner})`;
      break;
    }
    case "avg": {
      const inner = qualifiedFilter
        ? `CASE WHEN ${qualifiedFilter} THEN ${colRef} ELSE NULL END`
        : colRef;
      aggExpr = `COALESCE(AVG(${inner}), 0)`;
      break;
    }
  }

  if (measure.scaleDivisor && measure.scaleDivisor !== 1) {
    return `(${aggExpr}) / ${measure.scaleDivisor}.0`;
  }
  return aggExpr;
}

function substituteDerivedExpression(
  expression: string,
  baseMeasureToCteRef: Map<string, string>
): string {
  const segments = expression.split(/('(?:[^'\\]|\\.)*')/g);
  return segments
    .map((seg, idx) => {
      if (idx % 2 === 1) {
        return seg;
      }
      return seg.replace(/\b([a-zA-Z_][a-zA-Z0-9_]*)\b/g, (token) => {
        return baseMeasureToCteRef.get(token) ?? token;
      });
    })
    .join("");
}

export function compileSemanticPlan(
  plan: SemanticQueryPlan,
  schema: SemanticSchema,
  options: CompileOptions = {}
): CompiledSemanticQuery {
  const ungroupedControl = options.ungroupedControl ?? false;
  const deduplicateKeys = options.deduplicateKeys ?? false;
  const dateRangeBounds = resolveDateRangeBounds(
    plan.dateRange,
    plan.comparePriorPeriod,
    options.now
  );

  // 1. Resolve requested measures (base + derived)
  const baseMap = new Map<string, ResolvedBaseMeasure>();
  const derivedList: ResolvedDerivedMeasure[] = [];
  const requestedOutputFields = new Set<string>();

  for (const mName of plan.measures) {
    const derivedDef = schema.derivedMeasures[mName];
    if (derivedDef) {
      const deps: Array<{ modelName: string; measureName: string }> = [];
      for (const depRef of derivedDef.dependsOn) {
        const resolved = resolveBaseMeasureRef(depRef, schema);
        deps.push({ modelName: resolved.modelName, measureName: resolved.measureName });
        const key = `${resolved.modelName}.${resolved.measureName}`;
        if (!baseMap.has(key)) {
          baseMap.set(key, {
            alias: resolved.measureName,
            modelName: resolved.modelName,
            measureName: resolved.measureName,
            def: resolved.def,
            requestedDirectly: false,
          });
        }
      }
      derivedList.push({
        alias: mName,
        expression: derivedDef.expression,
        dependsOn: deps,
        unit: derivedDef.unit,
      });
      requestedOutputFields.add(mName);
    } else {
      const resolved = resolveBaseMeasureRef(mName, schema);
      const key = `${resolved.modelName}.${resolved.measureName}`;
      const existing = baseMap.get(key);
      if (existing) {
        existing.requestedDirectly = true;
      } else {
        baseMap.set(key, {
          alias: resolved.measureName,
          modelName: resolved.modelName,
          measureName: resolved.measureName,
          def: resolved.def,
          requestedDirectly: true,
        });
      }
      requestedOutputFields.add(resolved.measureName);
      requestedOutputFields.add(key);
    }
  }

  const baseMeasures = Array.from(baseMap.values());

  // Check for alias collisions among base measures from different models
  const seenMeasureAliases = new Set<string>();
  for (const bm of baseMeasures) {
    if (seenMeasureAliases.has(bm.alias)) {
      bm.alias = `${bm.modelName}_${bm.measureName}`;
    }
    seenMeasureAliases.add(bm.alias);
  }

  // 2. Resolve dimensions (ignored when ungroupedControl is true)
  const resolvedDimensions: ResolvedDimension[] = ungroupedControl
    ? []
    : plan.dimensions.map((d) => resolveDimensionField(d, schema));

  // Deduplicate dimension aliases if two models share the same dim name
  const dimAliasCount = new Map<string, number>();
  for (const dim of resolvedDimensions) {
    dimAliasCount.set(dim.alias, (dimAliasCount.get(dim.alias) ?? 0) + 1);
  }
  for (const dim of resolvedDimensions) {
    if ((dimAliasCount.get(dim.alias) ?? 0) > 1) {
      dim.alias = `${dim.modelName}_${dim.alias}`;
    }
    requestedOutputFields.add(dim.alias);
    requestedOutputFields.add(dim.key);
  }

  const hasTimeGrain = !ungroupedControl && plan.timeGrain !== null;
  if (hasTimeGrain) {
    requestedOutputFields.add("period");
  }

  // 3. Resolve filters
  const resolvedFilters = plan.filters.map((f) => ({
    dim: resolveDimensionField(f.field, schema),
    op: f.op,
    value: f.value,
  }));

  // Validate orderBy if specified
  if (plan.orderBy) {
    const orderField = plan.orderBy.field;
    if (!requestedOutputFields.has(orderField)) {
      throw new SemanticCompilationError(
        `orderBy field '${orderField}' must be one of the selected measures, dimensions, or 'period'.`
      );
    }
  }

  // 4. Group base measures by fact model
  const measuresByModel = new Map<string, ResolvedBaseMeasure[]>();
  for (const bm of baseMeasures) {
    const list = measuresByModel.get(bm.modelName) ?? [];
    list.push(bm);
    measuresByModel.set(bm.modelName, list);
  }

  const factModels = Array.from(measuresByModel.keys());
  const touchedModels = new Set<string>(factModels);
  const joinPlans: JoinPlan[] = [];

  const params: Array<string | number> = [];
  const pushParam = (val: string | number): string => {
    params.push(val);
    return `$${params.length}`;
  };

  // 5. Build isolated CTE per fact model
  const cteClauses: string[] = [];

  for (const factModelName of factModels) {
    const factModel = schema.models[factModelName];
    if (!factModel) {
      throw new SemanticCompilationError(`Unknown fact model: '${factModelName}'`);
    }
    validateSqlIdentifier(factModel.sqlTable, `${factModelName}.sqlTable`);
    validateSqlIdentifier(factModel.primaryKey, `${factModelName}.primaryKey`);
    validateSqlIdentifier(factModel.timestampCol, `${factModelName}.timestampCol`);

    const baseAlias = `base_${factModelName}`;
    const requiredTargetModels = new Set<string>();
    for (const d of resolvedDimensions) {
      if (d.modelName !== factModelName) {
        requiredTargetModels.add(d.modelName);
      }
    }
    for (const f of resolvedFilters) {
      if (f.dim.modelName !== factModelName) {
        requiredTargetModels.add(f.dim.modelName);
      }
    }

    // Collect ordered deduplicated join edges via BFS
    const joinEdgeMap = new Map<string, JoinEdge>();
    const orderedEdges: JoinEdge[] = [];
    for (const targetModel of requiredTargetModels) {
      const path = findSafeJoinPath(factModelName, targetModel, schema.joinGraph);
      for (const edge of path) {
        touchedModels.add(edge.toModel);
        if (!joinEdgeMap.has(edge.toModel)) {
          joinEdgeMap.set(edge.toModel, edge);
          orderedEdges.push(edge);
        }
      }
    }
    joinPlans.push({ factModel: factModelName, edges: orderedEdges });

    const modelAliasFor = (mName: string): string =>
      mName === factModelName ? baseAlias : `j_${mName}`;

    // FROM clause (optionally deduplicated by idempotencyKey)
    let fromSql: string;
    if (deduplicateKeys && factModel.idempotencyKey) {
      validateSqlIdentifier(
        factModel.idempotencyKey,
        `${factModelName}.idempotencyKey`
      );
      fromSql = `(SELECT DISTINCT ON (${factModel.idempotencyKey}) * FROM ${factModel.sqlTable} ORDER BY ${factModel.idempotencyKey}, ${factModel.timestampCol} DESC) AS ${baseAlias}`;
    } else {
      fromSql = `${factModel.sqlTable} AS ${baseAlias}`;
    }

    // LEFT JOIN clauses
    const joinClauses: string[] = [];
    for (const edge of orderedEdges) {
      const targetModelDef = schema.models[edge.toModel];
      if (!targetModelDef) {
        throw new SemanticCompilationError(`Unknown join target model: '${edge.toModel}'`);
      }
      validateSqlIdentifier(targetModelDef.sqlTable, `${edge.toModel}.sqlTable`);
      validateSqlIdentifier(edge.fromCol, `${edge.fromModel}.${edge.fromCol}`);
      validateSqlIdentifier(edge.toCol, `${edge.toModel}.${edge.toCol}`);

      const leftAlias = modelAliasFor(edge.fromModel);
      const rightAlias = modelAliasFor(edge.toModel);
      joinClauses.push(
        `LEFT JOIN ${targetModelDef.sqlTable} AS ${rightAlias} ON ${leftAlias}.${edge.fromCol} = ${rightAlias}.${edge.toCol}`
      );
    }

    // SELECT projections + GROUP BY
    const selectItems: string[] = [];
    const groupByItems: string[] = [];

    for (const dim of resolvedDimensions) {
      const expr = `${modelAliasFor(dim.modelName)}.${dim.sqlCol}`;
      selectItems.push(`${expr} AS ${dim.alias}`);
      groupByItems.push(expr);
    }

    if (hasTimeGrain && plan.timeGrain) {
      if (!factModel.eventTimeCol) {
        throw new SemanticCompilationError(
          `Model '${factModelName}' does not define an eventTimeCol required for timeGrain '${plan.timeGrain}'.`
        );
      }
      validateSqlIdentifier(factModel.eventTimeCol, `${factModelName}.eventTimeCol`);
      const grainExpr = `DATE_TRUNC('${plan.timeGrain}', ${baseAlias}.${factModel.eventTimeCol})`;
      selectItems.push(`${grainExpr} AS period`);
      groupByItems.push(grainExpr);
    }

    const factMeasures = measuresByModel.get(factModelName) ?? [];
    for (const bm of factMeasures) {
      const expr = buildMeasureExpression(bm.def, factModel, baseAlias);
      selectItems.push(`${expr} AS ${bm.alias}`);
    }

    // WHERE clause (date bounds + filters)
    const whereConditions: string[] = [];
    if (factModel.eventTimeCol) {
      validateSqlIdentifier(factModel.eventTimeCol, `${factModelName}.eventTimeCol`);
      const timeColRef = `${baseAlias}.${factModel.eventTimeCol}`;
      const isSubscriptionStateModel =
        factModelName === "subscriptions" && !hasTimeGrain;

      if (isSubscriptionStateModel) {
        if (dateRangeBounds.end) {
          const endPh = pushParam(dateRangeBounds.end.toISOString());
          whereConditions.push(`${timeColRef} < ${endPh}`);
        }
      } else {
        if (dateRangeBounds.start) {
          const startPh = pushParam(dateRangeBounds.start.toISOString());
          whereConditions.push(`${timeColRef} >= ${startPh}`);
        }
        if (dateRangeBounds.end) {
          const endPh = pushParam(dateRangeBounds.end.toISOString());
          whereConditions.push(`${timeColRef} < ${endPh}`);
        }
      }
    }

    for (const flt of resolvedFilters) {
      const colRef = `${modelAliasFor(flt.dim.modelName)}.${flt.dim.sqlCol}`;
      if (flt.op === "in") {
        const arr = Array.isArray(flt.value) ? flt.value : [String(flt.value)];
        if (arr.length === 0) {
          whereConditions.push("1 = 0");
        } else {
          const placeholders = arr.map((item) => pushParam(item));
          whereConditions.push(`${colRef} IN (${placeholders.join(", ")})`);
        }
      } else {
        const scalar = Array.isArray(flt.value)
          ? flt.value[0] ?? ""
          : flt.value;
        const ph = pushParam(scalar);
        whereConditions.push(`${colRef} ${flt.op} ${ph}`);
      }
    }

    const cteParts = [
      `SELECT\n    ${selectItems.join(",\n    ")}`,
      `FROM ${fromSql}`,
      ...joinClauses,
    ];
    if (whereConditions.length > 0) {
      cteParts.push(`WHERE ${whereConditions.join("\n    AND ")}`);
    }
    if (groupByItems.length > 0) {
      cteParts.push(`GROUP BY ${groupByItems.join(", ")}`);
    }

    cteClauses.push(`cte_${factModelName} AS (\n  ${cteParts.join("\n  ")}\n)`);
  }

  // 6. Spine CTE + Outer Assembly
  const grainAliases = resolvedDimensions.map((d) => d.alias);
  if (hasTimeGrain) {
    grainAliases.push("period");
  }

  const hasGrain = grainAliases.length > 0;
  const useSpine = factModels.length > 1 && hasGrain;

  if (useSpine) {
    const unionSelects = factModels.map(
      (m) => `SELECT ${grainAliases.join(", ")} FROM cte_${m}`
    );
    cteClauses.push(`cte_spine AS (\n  ${unionSelects.join("\n  UNION\n  ")}\n)`);
  }

  const baseMeasureCteRef = new Map<string, string>();
  for (const bm of baseMeasures) {
    baseMeasureCteRef.set(
      bm.measureName,
      `COALESCE(cte_${bm.modelName}.${bm.alias}, 0)`
    );
  }

  const outerSelectItems: string[] = [];
  const grainSourceAlias = useSpine ? "cte_spine" : `cte_${factModels[0]!}`;
  for (const g of grainAliases) {
    outerSelectItems.push(`${grainSourceAlias}.${g} AS ${g}`);
  }

  for (const bm of baseMeasures) {
    if (bm.requestedDirectly) {
      outerSelectItems.push(
        `COALESCE(cte_${bm.modelName}.${bm.alias}, 0) AS ${bm.alias}`
      );
    }
  }

  for (const dm of derivedList) {
    const expr = substituteDerivedExpression(dm.expression, baseMeasureCteRef);
    outerSelectItems.push(`(${expr}) AS ${dm.alias}`);
  }

  let outerFromClause: string;
  if (useSpine) {
    const joins = factModels.map((m) => {
      const conds = grainAliases.map(
        (g) =>
          `COALESCE(CAST(cte_spine.${g} AS TEXT), '__MG_NULL__') = COALESCE(CAST(cte_${m}.${g} AS TEXT), '__MG_NULL__')`
      );
      return `LEFT JOIN cte_${m} ON ${conds.join(" AND ")}`;
    });
    outerFromClause = `FROM cte_spine\n${joins.join("\n")}`;
  } else if (factModels.length === 1) {
    outerFromClause = `FROM cte_${factModels[0]!}`;
  } else {
    // Multiple fact models with 0 grain columns -> CROSS JOIN 1-row CTEs
    const [first, ...rest] = factModels;
    const crossJoins = rest.map((m) => `CROSS JOIN cte_${m}`);
    outerFromClause = `FROM cte_${first!}\n${crossJoins.join("\n")}`;
  }

  // ORDER BY
  let orderBySql = "";
  if (!ungroupedControl) {
    if (plan.orderBy) {
      let targetOrderCol = plan.orderBy.field;
      if (targetOrderCol.includes(".")) {
        const matchingDim = resolvedDimensions.find((d) => d.key === targetOrderCol);
        const matchingBm = baseMeasures.find(
          (bm) => `${bm.modelName}.${bm.measureName}` === targetOrderCol
        );
        targetOrderCol = matchingDim?.alias ?? matchingBm?.alias ?? targetOrderCol;
      }
      const dir = plan.orderBy.direction.toUpperCase() === "ASC" ? "ASC" : "DESC";
      orderBySql = `\nORDER BY ${targetOrderCol} ${dir}`;
    } else if (hasTimeGrain) {
      orderBySql = "\nORDER BY period ASC";
    } else if (derivedList.length > 0) {
      orderBySql = `\nORDER BY ${derivedList[0]!.alias} DESC`;
    } else {
      const firstDirect = baseMeasures.find((b) => b.requestedDirectly);
      if (firstDirect) {
        orderBySql = `\nORDER BY ${firstDirect.alias} DESC`;
      }
    }
  }

  let limitSql = "";
  if (!ungroupedControl) {
    const limitPh = pushParam(plan.limit);
    limitSql = `\nLIMIT ${limitPh}`;
  }

  const finalSql = `WITH ${cteClauses.join(",\n")}\nSELECT\n  ${outerSelectItems.join(",\n  ")}\n${outerFromClause}${orderBySql}${limitSql}`;

  // Run AST Security Gate before returning
  assertSafeReadOnlySql(finalSql);

  return {
    sql: finalSql,
    params,
    touchedModels: Array.from(touchedModels).sort(),
    joinPlans,
    resolvedMeasures: {
      base: baseMeasures,
      derived: derivedList,
    },
    resolvedDimensions,
    dateRangeBounds,
  };
}
