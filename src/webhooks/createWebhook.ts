import type { CreateWebhookRequest, Webhook } from "../types/webhooks.js";
import { getSDKHeaders } from "../http.js";

export const createWebhook = async (
  apiKey: string,
  params: CreateWebhookRequest,
  userAgent?: string
): Promise<Webhook> => {
  const url = `https://api-mainnet.helius-rpc.com/v0/webhooks?api-key=${encodeURIComponent(apiKey)}`;

  const response = await fetch(url, {
    method: "POST",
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
