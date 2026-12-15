import type { Context } from "hono";
import type { IngestReview, IngestReviewMessage } from "../store/types.js";
import {
  getID,
  writeError,
  writeJson,
  type ApiContext,
} from "./context.js";

export function ingestReviewsApi(ctx: ApiContext) {
  async function loadReview(c: Context): Promise<IngestReview | Response> {
    try {
      const review = await ctx.db.getIngestReview(getID(c));
      if (!review) return writeError(c, 404, "review not found");
      return review;
    } catch (error) {
      return writeError(c, 500, errorMessage(error));
    }
  }

  return {
    async listIngestReviews(c: Context): Promise<Response> {
      try {
        return writeJson(c, 200, { reviews: await ctx.db.listIngestReviews(100) });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },

    async getIngestReview(c: Context): Promise<Response> {
      const review = await loadReview(c);
      if (review instanceof Response) return review;
      let messages: IngestReviewMessage[] = [];
      if (typeof ctx.db.listIngestReviewMessages === "function") {
        messages = await ctx.db.listIngestReviewMessages(getID(c)).catch(() => []);
      }
      return writeJson(c, 200, { review, messages });
    },

    async listIngestReviewPlans(c: Context): Promise<Response> {
      const review = await loadReview(c);
      if (review instanceof Response) return review;
      try {
        return writeJson(c, 200, { plans: await ctx.db.listIngestReviewPlans(getID(c)) });
      } catch (error) {
        return writeError(c, 500, errorMessage(error));
      }
    },
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
