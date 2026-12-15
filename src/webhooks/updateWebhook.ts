import type { UpdateWebhookRequest, Webhook } from "../types/webhooks.js";
import { encodePathSegment, getSDKHeaders } from "../http.js";

export const updateWebhook = async (
  apiKey: string,
  webhookID: string,
  params: UpdateWebhookRequest,
  userAgent?: string
): Promise<Webhook> => {
  const url = `https://api-mainnet.helius-rpc.com/v0/webhooks/${encodePathSegment(webhookID, "webhookID")}?api-key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      ...getSDKHeaders(userAgent),
    },
    body: JSON.stringify(params),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`HTTP error! status: ${response.status} - ${errorText}`);
  }

  const data = await response.json();
  if (data.error) {
    throw new Error(`Helius error: ${JSON.stringify(data.error)}`);
  }

  return data as Webhook;
};
