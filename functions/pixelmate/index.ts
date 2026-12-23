import { attachDatabasePool } from "@neon/functions";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { Pool } from "pg";

const databaseUrl = process.env.DATABASE_URL;
const authBaseUrl = process.env.NEON_AUTH_BASE_URL;
const authJwksUrl = process.env.NEON_AUTH_JWKS_URL;

if (!databaseUrl || !authBaseUrl || !authJwksUrl) {
  throw new Error("DATABASE_URL and Managed Auth variables are required");
}

const pool = new Pool({ connectionString: databaseUrl, max: 5 });
attachDatabasePool(pool);

const authOrigin = new URL(authBaseUrl).origin;
const jwks = createRemoteJWKSet(new URL(authJwksUrl));
const allowedOrigins = new Set([
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "https://pixelmate-eight.vercel.app/"
]);
const maximumRequestBytes = 12 * 1024 * 1024;
const validObjectTypes = new Set(["image", "text", "line", "rect", "triangle", "circle", "freehand"]);

function responseHeaders(origin) {
  return {
    ...(origin && allowedOrigins.has(origin) ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Vary": "Origin",
  };
}

function jsonResponse(data, status, origin) {
  return Response.json(data, { status, headers: responseHeaders(origin) });
}

function errorResponse(message, status, origin) {
  return jsonResponse({ error: message }, status, origin);
}

function isIntegerInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function isPixelPoint(point, project) {
  return point && typeof point === "object"
    && isIntegerInRange(point.x, 0, project.width - 1)
    && isIntegerInRange(point.y, 0, project.height - 1);
}

function isByteArray(values, length) {
  return Array.isArray(values)
    && values.length === length
    && values.every((value) => isIntegerInRange(value, 0, 255));
}

function isValidProject(project) {
  if (!project || typeof project !== "object"
    || project.format !== "pixelmate-project"
    || project.version !== 1
    || typeof project.name !== "string"
    || !project.name.trim()
    || project.name.length > 80
    || !isIntegerInRange(project.width, 1, 512)
    || !isIntegerInRange(project.height, 1, 512)
    || !["oled", "tft"].includes(project.displayType)
    || !isByteArray(project.bitmap, project.width * project.height * 4)
    || !Array.isArray(project.objects)
    || project.objects.length > 10000) return false;

  return project.objects.every((shape) => {
    if (!shape || typeof shape !== "object" || Array.isArray(shape)
      || !validObjectTypes.has(shape.type)
      || (shape.visible !== undefined && typeof shape.visible !== "boolean")) return false;

    if (shape.type === "image") {
      const image = shape.imageData;
      return isIntegerInRange(shape.x, 0, project.width - 1)
        && isIntegerInRange(shape.y, 0, project.height - 1)
        && isIntegerInRange(shape.width, 1, 512)
        && isIntegerInRange(shape.height, 1, 512)
        && shape.x + shape.width <= project.width
        && shape.y + shape.height <= project.height
        && image
        && isIntegerInRange(image.width, 1, 512)
        && isIntegerInRange(image.height, 1, 512)
        && isByteArray(image.data, image.width * image.height * 4);
    }

    if (shape.type === "freehand") {
      return Array.isArray(shape.points)
        && shape.points.length > 0
        && shape.points.length <= 250000
        && shape.points.every((point) => isPixelPoint(point, project))
        && (shape.pathStarts === undefined
          || (Array.isArray(shape.pathStarts) && shape.pathStarts.every((index) =>
            isIntegerInRange(index, 0, shape.points.length - 1))))
        && (shape.erasedPixels === undefined
          || (Array.isArray(shape.erasedPixels) && shape.erasedPixels.every((point) => isPixelPoint(point, project))));
    }

    if (shape.type === "text") {
      return isIntegerInRange(shape.x, 0, project.width - 1)
        && isIntegerInRange(shape.y, 0, project.height - 1)
        && typeof shape.text === "string"
        && shape.text.length <= 4000
        && isIntegerInRange(shape.size, 1, 8);
    }

    return ["x1", "y1", "x2", "y2"].every((key) =>
      isIntegerInRange(shape[key], 0, key.startsWith("x") ? project.width - 1 : project.height - 1));
  });
}

async function readJsonBody(request) {
  const contentLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(contentLength) && contentLength > maximumRequestBytes) {
    throw Object.assign(new Error("Project is too large"), { status: 413 });
  }

  const reader = request.body?.getReader();
  if (!reader) throw Object.assign(new Error("Request body is required"), { status: 400 });
  const chunks = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maximumRequestBytes) {
      await reader.cancel();
      throw Object.assign(new Error("Project is too large"), { status: 413 });
    }
    chunks.push(value);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    throw Object.assign(new Error("Invalid JSON body"), { status: 400 });
  }
}

async function authenticate(request) {
  const authorization = request.headers.get("authorization");
  if (!authorization?.toLowerCase().startsWith("bearer ")) return null;
  try {
    const { payload } = await jwtVerify(authorization.slice(7), jwks, {
      algorithms: ["EdDSA"],
      issuer: authOrigin,
    });
    return typeof payload.sub === "string" && payload.sub ? payload.sub : null;
  } catch {
    return null;
  }
}

async function handleProjects(request, userId, origin) {
  const url = new URL(request.url);
  if (request.method === "GET" && url.pathname === "/projects") {
    const result = await pool.query(
      "SELECT id, name, created_at, updated_at FROM pixelmate_projects WHERE owner_id = $1 ORDER BY updated_at DESC LIMIT 100",
      [userId],
    );
    return jsonResponse({ projects: result.rows }, 200, origin);
  }

  if (request.method === "POST" && url.pathname === "/projects") {
    if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      return errorResponse("Content-Type must be application/json", 415, origin);
    }
    const body = await readJsonBody(request);
    const project = body?.project;
    if (!isValidProject(project)) return errorResponse("Invalid project data", 400, origin);

    const id = body.id === undefined ? crypto.randomUUID() : body.id;
    if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
      return errorResponse("Invalid project ID", 400, origin);
    }
    const result = await pool.query(
      `INSERT INTO pixelmate_projects (id, owner_id, name, project_data)
       VALUES ($1, $2, $3, $4::jsonb)
       ON CONFLICT (owner_id, id)
       DO UPDATE SET name = EXCLUDED.name, project_data = EXCLUDED.project_data, updated_at = now()
       RETURNING id, name, updated_at`,
      [id, userId, project.name.trim(), JSON.stringify(project)],
    );
    return jsonResponse({ project: result.rows[0] }, 200, origin);
  }

  const match = url.pathname.match(/^\/projects\/([0-9a-f-]{36})$/i);
  if (request.method === "GET" && match) {
    const result = await pool.query(
      "SELECT id, project_data FROM pixelmate_projects WHERE owner_id = $1 AND id = $2",
      [userId, match[1]],
    );
    if (!result.rowCount) return errorResponse("Project not found", 404, origin);
    return jsonResponse({ id: result.rows[0].id, project: result.rows[0].project_data }, 200, origin);
  }

  return errorResponse("Not found", 404, origin);
}

export default async function handler(request) {
  const origin = request.headers.get("origin");
  const headers = responseHeaders(origin);
  if (origin && !allowedOrigins.has(origin)) {
    return errorResponse("Origin not allowed", 403, null);
  }
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers });

  const userId = await authenticate(request);
  if (!userId) return errorResponse("Unauthorized", 401, origin);

  try {
    return await handleProjects(request, userId, origin);
  } catch (error) {
    if (error?.status === 400 || error?.status === 413) {
      return errorResponse(error.message, error.status, origin);
    }
    console.error("Pixelmate project API failed", error);
    return errorResponse("Project service is temporarily unavailable", 500, origin);
  }
}
