/** Validation of the admin points API. Apart from points.ts, which every marketplace page loads. */
import { z } from "zod";
import {
  POINT_ACTIVITIES,
  POINT_SCOPES,
  POINT_WINDOW_HOURS_MAX,
  POINT_WINDOW_HOURS_MIN,
  isPointActivityAllowedForScope,
} from "./points.ts";

const windowHoursSchema = z
  .number()
  .int("Use whole hours")
  .min(POINT_WINDOW_HOURS_MIN, `At least ${POINT_WINDOW_HOURS_MIN} hour`)
  .max(POINT_WINDOW_HOURS_MAX, `At most ${POINT_WINDOW_HOURS_MAX} hours`);

export const scopeUpdateSchema = z
  .object({
    enabled: z.boolean().optional(),
    windowHours: windowHoursSchema.optional(),
  })
  .refine(
    (data) => data.enabled !== undefined || data.windowHours !== undefined,
    { message: "Nothing to update" },
  );

export type ScopeUpdateInput = z.output<typeof scopeUpdateSchema>;

export const ruleCreateSchema = z
  .object({
    scope: z.enum(POINT_SCOPES),
    activity: z.enum(POINT_ACTIVITIES),
    points: z.number().int().min(1, "At least 1 point").max(1_000_000, "At most 1,000,000 points"),
    enabled: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (!isPointActivityAllowedForScope(data.scope, data.activity)) {
      ctx.addIssue({
        code: "custom",
        path: ["activity"],
        message: "ARIWA token rules can only belong to the ARIWA pool.",
      });
    }
  });

export type RuleCreateInput = z.output<typeof ruleCreateSchema>;

export const ruleUpdateSchema = z
  .object({
    points: z.number().int().min(1, "At least 1 point").max(1_000_000, "At most 1,000,000 points").optional(),
    enabled: z.boolean().optional(),
  })
  .refine(
    (data) => data.points !== undefined || data.enabled !== undefined,
    { message: "Nothing to update" },
  );

export type RuleUpdateInput = z.output<typeof ruleUpdateSchema>;
