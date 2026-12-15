import type { ProjectDetails } from "./types.js";
import { authRequest } from "./utils.js";
import { encodePathSegment } from "../http.js";

export async function getProject(
  jwt: string,
  id: string,
  userAgent?: string
): Promise<ProjectDetails> {
  return authRequest<ProjectDetails>(
    `/projects/${encodePathSegment(id, "id")}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${jwt}` },
    },
    userAgent
  );
}
