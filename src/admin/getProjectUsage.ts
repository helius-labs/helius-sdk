import type { ProjectUsage } from "./types.js";
import { adminRequest } from "./utils.js";
import { encodePathSegment } from "../http.js";

export async function getProjectUsage(
  apiKey: string,
  projectId: string,
  userAgent?: string
): Promise<ProjectUsage> {
  return adminRequest<ProjectUsage>(
    apiKey,
    `/admin/projects/${encodePathSegment(projectId, "projectId")}/usage`,
    {
      method: "GET",
    },
    userAgent
  );
}
