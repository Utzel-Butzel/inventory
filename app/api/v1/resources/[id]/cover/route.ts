import { resolveAiPrompt } from "@/lib/ai-prompt-store";
import { AiPromptSelectionError } from "@/lib/ai-prompt-templates";
import { and, asc, eq, sql } from "drizzle-orm";

import { aiIdempotencyOperations, media, resources } from "@/db/schema";
import {
  generateCoverImage,
} from "@/lib/ai";
import { aiUsageEstimate } from "@/lib/ai-billing";
import {
  aiOperationResponseValues,
  claimAiOperation,
  finishAiOperation,
  releaseAiOperation,
  respondToAiOperationClaim,
  respondToFinishedAiOperation,
} from "@/lib/ai-idempotency";
import {
  AiMonthlyBudgetExceededError,
  aiBudgetErrorBody,
  trackAiUsage,
} from "@/lib/ai-usage";
import {
  consumePaidAiRateLimit,
  paidAiRateLimitHeaders,
} from "@/lib/ai-rate-limit";
import { requireResourcePermission } from "@/lib/api-auth";
import { coverSourceImages, selectCoverSource } from "@/lib/cover-generation-contract";
import { db } from "@/lib/db";
import { hashIdempotentPayload, readIdempotencyKey } from "@/lib/idempotency";
import { resolveImageGenerationModel } from "@/lib/image-generation-models";
import { getResource } from "@/lib/resources";
import {
  deleteStoredMedia,
  readMediaBytes,
  storeMedia,
} from "@/lib/storage";
import { coverInputSchema } from "@/lib/validators";
import { enqueueWebhookEvent } from "@/lib/webhooks";

type Context = { params: Promise<{ id: string }> };

export const runtime = "nodejs";
export const maxDuration = 300;

export async function POST(request: Request, context: Context) {
  const { id } = await context.params;
  const authorization = await requireResourcePermission(request, "ai.images", id);
  if (authorization.response) return authorization.response;
  const idempotency = readIdempotencyKey(request);
  if (idempotency.error) return idempotency.error;

  let body: unknown = {};
  try {
    body = await request.json();
  } catch {
    // The default prompt and first image are valid without a body.
  }
  const parsed = coverInputSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: "Invalid cover request.", details: parsed.error.flatten() },
      { status: 422 },
    );
  }
  let operationId: string | null = null;
  if (idempotency.key) {
    const claim = await claimAiOperation({
      organizationId: authorization.identity.organizationId,
      operation: "cover",
      idempotencyKey: idempotency.key,
      resourceId: id,
      requestHash: hashIdempotentPayload({
        actor: authorization.identity.subject,
        resourceId: id,
        input: parsed.data,
      }),
    });
    if (claim.kind !== "claimed") {
      return respondToAiOperationClaim(claim, idempotency.key, authorization.identity);
    }
    operationId = claim.operationId;
  }

  const finish = async (
    body: Record<string, unknown>,
    status: number,
    headers?: Record<string, string>,
  ) => {
    if (operationId) {
      await finishAiOperation({
        organizationId: authorization.identity.organizationId,
        operationId,
        body,
        status,
        headers,
      });
    }
    return respondToFinishedAiOperation({
      reader: authorization.identity,
      body,
      status,
      headers,
      idempotencyKey: idempotency.key,
    });
  };
  const finishTransient = async (
    body: Record<string, unknown>,
    status: number,
    headers?: Record<string, string>,
  ) => {
    if (operationId) {
      try {
        await releaseAiOperation(
          authorization.identity.organizationId,
          operationId,
        );
      } catch (error) {
        console.error("Unable to release the transient AI cover claim.", error);
      }
    }
    return respondToFinishedAiOperation({
      reader: authorization.identity,
      body,
      status,
      headers,
      idempotencyKey: idempotency.key,
    });
  };

  const imageModel = resolveImageGenerationModel(parsed.data.modelId);
  if (!imageModel) {
    return finish(
      {
        error: parsed.data.modelId
          ? "The selected image generation model is unsupported or unavailable."
          : "No image generation model is configured or available.",
      },
      422,
    );
  }

  const resource = await getResource(
    authorization.identity.organizationId,
    id,
  );
  if (!resource) return finish({ error: "Not found" }, 404);

  let resolvedPrompt: string | undefined;
  try {
    resolvedPrompt = await resolveAiPrompt(authorization.identity.organizationId, parsed.data.transparentBackground ? "transparentCover" : "cover", parsed.data, resource);
  } catch (error) {
    if (error instanceof AiPromptSelectionError) return finish({ error: error.message }, 422);
    return finishTransient({ error: "Prompt templates are temporarily unavailable." }, 503);
  }

  const source = selectCoverSource(
    coverSourceImages(resource.media, resource.cover),
    parsed.data.sourceMediaId,
  );
  if (!source) {
    return finish(
      { error: "Choose an image to use as the cover source." },
      400,
    );
  }

  let sourceBytes: Buffer;
  try {
    sourceBytes = await readMediaBytes(source);
  } catch (error) {
    return finish(
      {
        error:
          error instanceof Error ? error.message : "Unable to read cover source.",
      },
      502,
    );
  }

  let limit;
  try {
    limit = await consumePaidAiRateLimit({
      organizationId: authorization.identity.organizationId,
      operation: "cover",
      identity: authorization.identity,
    });
  } catch (error) {
    console.error("Unable to check the AI cover rate limit.", error);
    return finishTransient(
      { error: "AI rate limiting is temporarily unavailable." },
      503,
    );
  }
  if (!limit.allowed) {
    return finishTransient(
      {
        error: limit.disabled
          ? "AI cover generation is disabled by the administrator."
          : "Image generation limit reached. Try again later.",
        code: limit.disabled ? "AI_IMAGE_GENERATION_DISABLED" : "AI_IMAGE_RATE_LIMIT_REACHED",
        limit: limit.limit,
        retryAfterSeconds: limit.retryAfterSeconds,
        resetsAt: limit.resetsAt.toISOString(),
      },
      429,
      paidAiRateLimitHeaders(limit),
    );
  }

  try {
    const transparentBackground = parsed.data.transparentBackground ?? false;
    const generated = await trackAiUsage({
      organizationId: authorization.identity.organizationId,
      estimate: aiUsageEstimate({
        action: "image_generation",
        provider: imageModel.provider,
        model: imageModel.model,
        maximumImageSize: parsed.data.maximumImageSize,
        quantity:
          transparentBackground &&
          (parsed.data.transparencyMethod ?? "difference-matting") ===
            "difference-matting"
            ? 2
            : 1,
      }),
      actor: authorization.identity,
      resourceId: id,
      metadata: {
        kind: "cover_edit",
        transparentBackground,
      },
      run: () => generateCoverImage({
        source: sourceBytes,
        sourceMimeType: source.mimeType,
        prompt: resolvedPrompt!,
        imageModel,
        maximumImageSize: parsed.data.maximumImageSize,
        transparentBackground,
        transparencyMethod: parsed.data.transparencyMethod,
      }),
    });
    const fileExtension = generated.mimeType === "image/png" ? "png" : "jpg";
    const stored = await storeMedia({
      bytes: generated.bytes,
      mimeType: generated.mimeType,
      originalName: `${resource.name.replace(/[^a-zA-Z0-9]+/g, "-").toLowerCase()}-ai-cover.${fileExtension}`,
      resourceId: resource.id,
    });

    let responseBody: Record<string, unknown>;
    try {
      responseBody = await db.transaction(async (transaction) => {
        await transaction
          .update(media)
          .set({ position: sql`${media.position} + 1` })
          .where(
            and(
              eq(media.organizationId, authorization.identity.organizationId),
              eq(media.resourceId, resource.id),
            ),
          );
        await transaction.insert(media).values({
          organizationId: authorization.identity.organizationId,
          resourceId: resource.id,
          ...stored,
          position: 0,
          source: "ai",
          altText: generated.transparentBackground
            ? `AI-generated transparent-background cover of ${resource.name}`
            : `AI-generated studio cover of ${resource.name}`,
        });
        const [updated] = await transaction
          .update(resources)
          .set({
            aiMetadata: {
              ...(resource.aiMetadata ?? {}),
              analyzedAt: new Date().toISOString(),
              model: generated.model,
              generatedFields: Array.from(
                new Set([
                  ...(resource.aiMetadata?.generatedFields ?? []),
                  "cover",
                ]),
              ),
            },
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(resources.organizationId, authorization.identity.organizationId),
              eq(resources.id, resource.id),
            ),
          )
          .returning();
        if (!updated) throw new Error("Resource disappeared during cover generation.");
        const mediaRows = await transaction
          .select()
          .from(media)
          .where(
            and(
              eq(media.organizationId, authorization.identity.organizationId),
              eq(media.resourceId, resource.id),
            ),
          )
          .orderBy(asc(media.position));
        const resourceSnapshot = {
          ...updated,
          media: mediaRows,
          cover: mediaRows.find((item) => item.kind === "image") ?? null,
        };
        const body = {
          resource: resourceSnapshot,
          generation: {
            id: generated.id,
            provider: generated.provider,
            model: generated.model,
            label: generated.label,
            transparentBackground: generated.transparentBackground,
            transparencyMethod: generated.transparencyMethod,
          },
        };
        await enqueueWebhookEvent(transaction, {
          organizationId: authorization.identity.organizationId,
          type: "inventory.resource.updated",
          aggregateType: "resource",
          aggregateId: updated.id,
          actor: authorization.identity.subject,
          data: {
            resource: resourceSnapshot,
            changedFields: ["aiMetadata", "media", "cover"],
          },
        });
        if (operationId) {
          await transaction
            .update(aiIdempotencyOperations)
            .set(aiOperationResponseValues({ body, status: 200 }))
            .where(
              and(
                eq(
                  aiIdempotencyOperations.organizationId,
                  authorization.identity.organizationId,
                ),
                eq(aiIdempotencyOperations.id, operationId),
              ),
            );
        }
        return body;
      });
    } catch (error) {
      await deleteStoredMedia(stored);
      throw error;
    }
    return respondToFinishedAiOperation({
      reader: authorization.identity,
      body: responseBody,
      status: 200,
      idempotencyKey: idempotency.key,
    });
  } catch (error) {
    if (error instanceof AiMonthlyBudgetExceededError) {
      return finishTransient(
        aiBudgetErrorBody(error),
        429,
        paidAiRateLimitHeaders(limit),
      );
    }
    return finish(
      {
        error:
          error instanceof Error ? error.message : "Unable to generate cover image.",
      },
      502,
    );
  }
}
