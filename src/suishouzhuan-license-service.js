import crypto, { randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma.js";

const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, "..", "data");
const PRIVATE_KEY_FILE = path.join(DATA_DIR, "suishouzhuan-license-private.pem");
const PUBLIC_KEY_FILE = path.join(DATA_DIR, "suishouzhuan-license-public.pem");

let cachedPrivateKeyPem = null;
let cachedPublicKeyPem = null;

export function ensureSuiShouZhuanLicenseKeys() {
  if (cachedPrivateKeyPem && cachedPublicKeyPem) {
    return;
  }

  const rawEnv = process.env.SUISHOUZHUAN_LICENSE_PRIVATE_KEY_PEM;
  const envPem = typeof rawEnv === "string" ? rawEnv.replace(/\\n/g, "\n").trim() : "";

  if (envPem) {
    cachedPrivateKeyPem = envPem;
    cachedPublicKeyPem = crypto.createPublicKey(envPem).export({ type: "spki", format: "pem" });
    return;
  }

  if (existsSync(PRIVATE_KEY_FILE)) {
    const filePem = readFileSync(PRIVATE_KEY_FILE, "utf8").trim();
    if (filePem) {
      cachedPrivateKeyPem = filePem;
      cachedPublicKeyPem = crypto.createPublicKey(filePem).export({ type: "spki", format: "pem" });
      return;
    }
  }

  mkdirSync(DATA_DIR, { recursive: true });
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  writeFileSync(PRIVATE_KEY_FILE, privateKey, { encoding: "utf8", mode: 0o600 });
  writeFileSync(PUBLIC_KEY_FILE, publicKey, "utf8");
  cachedPrivateKeyPem = privateKey;
  cachedPublicKeyPem = publicKey;
  console.warn(
    `[suishouzhuan-license] SUISHOUZHUAN_LICENSE_PRIVATE_KEY_PEM 未配置，已自动生成密钥对到 ${PRIVATE_KEY_FILE}`,
  );
}

export function getSuiShouZhuanLicensePublicKeyPem() {
  ensureSuiShouZhuanLicenseKeys();
  return cachedPublicKeyPem;
}

export function normalizeSuiShouZhuanCode(rawCode) {
  return String(rawCode ?? "")
    .replace(/[\s-]+/g, "")
    .toUpperCase();
}

function sanitizePrefix(prefix = "SSZ") {
  const normalized = String(prefix ?? "SSZ")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
  return normalized || "SSZ";
}

function randomChunk(length) {
  const bytes = randomBytes(length);
  return Array.from(bytes, (byte) => CODE_CHARS[byte % CODE_CHARS.length]).join("");
}

function createFormattedCode(prefix = "SSZ") {
  return `${prefix}-${randomChunk(4)}-${randomChunk(4)}-${randomChunk(4)}`;
}

function normalizeMachineId(rawMachineId) {
  const value = String(rawMachineId ?? "").trim().toLowerCase();
  if (!/^[a-f0-9]{32,128}$/.test(value)) {
    throw new Error("SUISHOUZHUAN_INVALID_MACHINE_ID");
  }
  return value;
}

/**
 * Raw device identifier (Windows MachineGuid) kept only so admins can recognize
 * a customer's machine. License binding and signatures still use the hashed id.
 */
function normalizeRawMachineId(rawMachineId) {
  const value = String(rawMachineId ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return value ? value.slice(0, 128) : null;
}

function signLicensePayload({ code, machineId, activatedAt }) {
  ensureSuiShouZhuanLicenseKeys();
  const payloadObj = {
    product: "suishouzhuan",
    code,
    machineId,
    activatedAt,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const signature = crypto
    .sign("sha256", Buffer.from(payloadB64, "ascii"), {
      key: cachedPrivateKeyPem,
      dsaEncoding: "ieee-p1363",
    })
    .toString("base64url");

  return {
    version: 1,
    payload: payloadB64,
    signature,
  };
}

function formatRow(row) {
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    machineId: row.machine_id ?? null,
    rawMachineId: row.raw_machine_id ?? null,
    activatedAt: row.activated_at ? new Date(row.activated_at).toISOString() : null,
    lastUsedAt: row.last_used_at ? new Date(row.last_used_at).toISOString() : null,
    note: row.note ?? null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function generateSuiShouZhuanLicenses({ count = 10, prefix = "SSZ", note = null } = {}) {
  const safeCount = Math.max(1, Math.min(200, Math.floor(Number(count) || 0)));
  const safePrefix = sanitizePrefix(prefix);
  const safeNote = typeof note === "string" && note.trim() ? note.trim().slice(0, 200) : null;

  const created = [];
  const seen = new Set();

  while (created.length < safeCount) {
    const code = createFormattedCode(safePrefix);
    const codeNorm = normalizeSuiShouZhuanCode(code);
    if (seen.has(codeNorm)) continue;
    seen.add(codeNorm);

    const id = randomUUID();
    const inserted = await prisma.$queryRaw`
      INSERT INTO suishouzhuan_licenses (id, code, code_norm, status, note)
      VALUES (${id}, ${code}, ${codeNorm}, 'available', ${safeNote})
      ON CONFLICT (code_norm) DO NOTHING
      RETURNING id, code, status, machine_id, raw_machine_id, activated_at, last_used_at, note, created_at, updated_at
    `;

    if (inserted.length > 0) {
      created.push(formatRow(inserted[0]));
    }
  }

  return created;
}

export async function listSuiShouZhuanLicenses({
  status = "all",
  search = "",
  page = 1,
  pageSize = null,
  limit = 200,
} = {}) {
  const safePage = Math.max(1, Math.floor(Number(page) || 1));
  const safePageSize = Math.max(
    1,
    Math.min(500, Math.floor(Number(pageSize ?? limit)) || 200),
  );
  const offset = (safePage - 1) * safePageSize;

  const keyword = String(search ?? "").trim();
  const escapedKeyword = keyword.replace(/[\\%_]/g, (char) => `\\${char}`);
  const likePattern = escapedKeyword ? `%${escapedKeyword}%` : null;

  const filters = [];
  if (status && status !== "all") {
    filters.push(Prisma.sql`status = ${status}`);
  }
  if (likePattern) {
    filters.push(Prisma.sql`(
      code ILIKE ${likePattern} ESCAPE '\\'
      OR machine_id ILIKE ${likePattern} ESCAPE '\\'
      OR raw_machine_id ILIKE ${likePattern} ESCAPE '\\'
      OR note ILIKE ${likePattern} ESCAPE '\\'
    )`);
  }
  const where = filters.length > 0 ? Prisma.sql`WHERE ${Prisma.join(filters, " AND ")}` : Prisma.empty;

  const rows = await prisma.$queryRaw(Prisma.sql`
    SELECT id, code, status, machine_id, raw_machine_id, activated_at, last_used_at, note, created_at, updated_at
    FROM suishouzhuan_licenses
    ${where}
    ORDER BY COALESCE(activated_at, created_at) DESC, id DESC
    LIMIT ${safePageSize} OFFSET ${offset}
  `);

  const countRows = await prisma.$queryRaw(Prisma.sql`
    SELECT COUNT(*)::int AS count
    FROM suishouzhuan_licenses
    ${where}
  `);
  const filteredTotal = Number(countRows[0]?.count) || 0;

  const counts = await prisma.$queryRaw`
    SELECT status, COUNT(*)::int AS count
    FROM suishouzhuan_licenses
    GROUP BY status
  `;

  const stats = { total: 0, available: 0, activated: 0, disabled: 0 };
  for (const item of counts) {
    const c = Number(item.count) || 0;
    stats.total += c;
    if (item.status === "available" || item.status === "activated" || item.status === "disabled") {
      stats[item.status] = c;
    }
  }

  return {
    licenses: rows.map(formatRow),
    stats,
    pagination: {
      page: safePage,
      pageSize: safePageSize,
      total: filteredTotal,
      totalPages: Math.max(1, Math.ceil(filteredTotal / safePageSize)),
    },
  };
}

export async function setSuiShouZhuanLicenseStatus({ code, status }) {
  const codeNorm = normalizeSuiShouZhuanCode(code);
  if (!codeNorm) {
    throw new Error("SUISHOUZHUAN_INVALID_CODE");
  }
  if (!["available", "disabled"].includes(status)) {
    throw new Error("INVALID_STATUS");
  }

  const rows =
    status === "available"
      ? await prisma.$queryRaw`
          UPDATE suishouzhuan_licenses
          SET status = 'available', machine_id = NULL, raw_machine_id = NULL,
              activated_at = NULL, last_used_at = NULL, updated_at = NOW()
          WHERE code_norm = ${codeNorm}
          RETURNING id, code, status, machine_id, raw_machine_id, activated_at, last_used_at, note, created_at, updated_at
        `
      : await prisma.$queryRaw`
          UPDATE suishouzhuan_licenses
          SET status = 'disabled', updated_at = NOW()
          WHERE code_norm = ${codeNorm}
          RETURNING id, code, status, machine_id, raw_machine_id, activated_at, last_used_at, note, created_at, updated_at
        `;

  if (rows.length === 0) {
    throw new Error("SUISHOUZHUAN_LICENSE_NOT_FOUND");
  }
  return formatRow(rows[0]);
}

/**
 * Check the desktop client's binding and record the latest successful startup check.
 */
export async function checkSuiShouZhuanLicense({ code, machineId }) {
  const codeNorm = normalizeSuiShouZhuanCode(code);
  if (!/^[A-Z0-9]{6,32}$/.test(codeNorm)) {
    throw new Error("SUISHOUZHUAN_INVALID_CODE");
  }

  const safeMachineId = normalizeMachineId(machineId);

  return prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw`
      SELECT id, code, status, machine_id
      FROM suishouzhuan_licenses
      WHERE code_norm = ${codeNorm}
      FOR UPDATE
    `;

    if (!row) {
      throw new Error("SUISHOUZHUAN_LICENSE_NOT_FOUND");
    }
    if (row.status === "disabled") {
      throw new Error("SUISHOUZHUAN_LICENSE_DISABLED");
    }
    if (row.status !== "activated") {
      throw new Error("SUISHOUZHUAN_LICENSE_UNBOUND");
    }
    if (row.machine_id !== safeMachineId) {
      throw new Error("SUISHOUZHUAN_LICENSE_ALREADY_BOUND");
    }

    await tx.$executeRaw`
      UPDATE suishouzhuan_licenses
      SET last_used_at = clock_timestamp()
      WHERE id = ${row.id}
    `;

    return { ok: true, code: row.code, status: row.status };
  });
}

export async function activateSuiShouZhuanLicense({ code, machineId, rawMachineId = null }) {
  const codeNorm = normalizeSuiShouZhuanCode(code);
  if (!/^[A-Z0-9]{6,32}$/.test(codeNorm)) {
    throw new Error("SUISHOUZHUAN_INVALID_CODE");
  }

  const safeMachineId = normalizeMachineId(machineId);
  const safeRawMachineId = normalizeRawMachineId(rawMachineId);

  const updated = await prisma.$queryRaw`
    UPDATE suishouzhuan_licenses
    SET
      status = 'activated',
      machine_id = ${safeMachineId},
      raw_machine_id = COALESCE(${safeRawMachineId}, raw_machine_id),
      activated_at = COALESCE(activated_at, NOW()),
      updated_at = NOW()
    WHERE code_norm = ${codeNorm}
      AND (status = 'available' OR (status = 'activated' AND machine_id = ${safeMachineId}))
    RETURNING id, code, status, machine_id, raw_machine_id, activated_at
  `;

  if (updated.length > 0) {
    const row = updated[0];
    const activatedAt = new Date(row.activated_at).toISOString();
    return {
      ok: true,
      code: row.code,
      machineId: row.machine_id,
      rawMachineId: row.raw_machine_id ?? null,
      activatedAt,
      license: signLicensePayload({
        code: row.code,
        machineId: row.machine_id,
        activatedAt,
      }),
    };
  }

  const existing = await prisma.$queryRaw`
    SELECT status, machine_id
    FROM suishouzhuan_licenses
    WHERE code_norm = ${codeNorm}
    LIMIT 1
  `;

  if (existing.length === 0) {
    throw new Error("SUISHOUZHUAN_LICENSE_NOT_FOUND");
  }

  const record = existing[0];
  if (record.status === "disabled") {
    throw new Error("SUISHOUZHUAN_LICENSE_DISABLED");
  }

  if (record.status === "activated" && record.machine_id && record.machine_id !== safeMachineId) {
    throw new Error("SUISHOUZHUAN_LICENSE_ALREADY_BOUND");
  }

  throw new Error("SUISHOUZHUAN_ACTIVATION_FAILED");
}
