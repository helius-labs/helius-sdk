import type { CheckoutStatusResponse } from "./types.js";
import { authRequest } from "./utils.js";
import { encodePathSegment } from "../http.js";

export async function getPaymentStatus(
  jwt: string,
  paymentIntentId: string,
  userAgent?: string
): Promise<CheckoutStatusResponse> {
  return authRequest<CheckoutStatusResponse>(
    `/checkout/${encodePathSegment(paymentIntentId, "paymentIntentId")}/status`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${jwt}` },
    },
    userAgent
  );
}
