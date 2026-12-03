import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(":")) return false;
  const [salt, keyHex] = storedHash.split(":");
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, "hex");
  const derived = crypto.scryptSync(String(password), salt, 64);
  if (keyBuf.length !== derived.length) return false;
  return crypto.timingSafeEqual(keyBuf, derived);
}

function toBase64Url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function fromBase64Url(str) {
  const padded = str.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (str.length % 4)) % 4);
  return Buffer.from(padded, "base64").toString("utf-8");
}

export class TokenManager {
  constructor(secretFilePath) {
    this.secretFilePath = secretFilePath;
    this.secret = process.env.AUTH_SECRET || null;
  }

  async getSecret() {
    if (this.secret) return this.secret;
    try {
      const existing = (await fs.readFile(this.secretFilePath, "utf-8")).trim();
      if (existing.length >= 32) {
        this.secret = existing;
        return this.secret;
      }
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }

    const generated = crypto.randomBytes(32).toString("hex");
    await fs.mkdir(path.dirname(this.secretFilePath), { recursive: true });
    await fs.writeFile(this.secretFilePath, generated, "utf-8");
    this.secret = generated;
    return this.secret;
  }

  async signToken(payload, ttlDays = 30) {
    const secret = await this.getSecret();
    const header = toBase64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const body = toBase64Url(
      JSON.stringify({
        ...payload,
        iat: Date.now(),
        exp: Date.now() + ttlDays * 24 * 60 * 60 * 1000,
      })
    );
    const data = `${header}.${body}`;
    const sig = toBase64Url(
      crypto.createHmac("sha256", secret).update(data).digest()
    );
    return `${data}.${sig}`;
  }

  async verifyToken(token) {
    if (!token || typeof token !== "string") return null;
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const [header, body, sig] = parts;
    const secret = await this.getSecret();
    const expectedSig = toBase64Url(
      crypto.createHmac("sha256", secret).update(`${header}.${body}`).digest()
    );
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }

    try {
      const parsed = JSON.parse(fromBase64Url(body));
      if (!parsed.exp || parsed.exp < Date.now() || !parsed.sub) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }
}
