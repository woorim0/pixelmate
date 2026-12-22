import { createAuthClient } from "@neon/auth";

const authUrl = import.meta.env.VITE_NEON_AUTH_URL;
const functionUrl = import.meta.env.VITE_NEON_FUNCTION_URL?.replace(/\/+$/, "");

export const authClient = createAuthClient(authUrl || window.location.origin);
export const hasNeonAuthConfig = Boolean(authUrl);

export async function getAuthToken() {
  if (!hasNeonAuthConfig) throw new Error("Neon Auth URL이 설정되지 않았습니다.");
  const { data, error } = await authClient.token();
  if (error) throw new Error(error.message || "인증 토큰을 가져오지 못했습니다.");
  if (!data?.token) throw new Error("로그인 세션이 만료되었습니다. 다시 로그인해 주세요.");
  return data.token;
}

async function requestProjects(path, options = {}) {
  if (!functionUrl) throw new Error("Neon Function URL이 설정되지 않았습니다.");
  const token = await getAuthToken();
  const response = await fetch(`${functionUrl}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`저장 서버에서 올바르지 않은 응답을 받았습니다 (${response.status}).`);
  }
  if (!response.ok) throw new Error(result.error || `저장 요청에 실패했습니다 (${response.status}).`);
  return result;
}

export async function fetchSavedProjects() {
  const result = await requestProjects("/projects");
  if (!Array.isArray(result.projects)) throw new Error("저장된 프로젝트 목록 응답이 올바르지 않습니다.");
  return result.projects;
}

export async function fetchSavedProject(id) {
  return requestProjects(`/projects/${encodeURIComponent(id)}`);
}

export async function saveSavedProject(project, id) {
  const result = await requestProjects("/projects", {
    method: "POST",
    body: JSON.stringify({ project, ...(id ? { id } : {}) }),
  });
  if (!result.project?.id) throw new Error("저장 서버가 프로젝트 ID를 반환하지 않았습니다.");
  return result.project;
}
