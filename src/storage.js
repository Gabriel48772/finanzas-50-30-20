import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_DATA_FILE = path.resolve(process.cwd(), "data", "finanzas.json");

export const DEFAULT_CONFIG = {
  moneda: "USD",
  simboloMoneda: "$",
  umbralGastoHormiga: 15,
};

const INITIAL_STATE = {
  ingresos: [],
  gastos: [],
  metasAhorro: [],
  gastosRecurrentes: [],
  prioridadesGasto: [],
  sueldoRegistros: [],
  categoriaReglas: {},
  configuracion: { ...DEFAULT_CONFIG },
};

function normalizeState(parsed = {}) {
  return {
    ingresos: Array.isArray(parsed.ingresos) ? parsed.ingresos : [],
    gastos: Array.isArray(parsed.gastos) ? parsed.gastos : [],
    metasAhorro: Array.isArray(parsed.metasAhorro) ? parsed.metasAhorro : [],
    gastosRecurrentes: Array.isArray(parsed.gastosRecurrentes)
      ? parsed.gastosRecurrentes
      : [],
    prioridadesGasto: Array.isArray(parsed.prioridadesGasto)
      ? parsed.prioridadesGasto
      : [],
    sueldoRegistros: Array.isArray(parsed.sueldoRegistros)
      ? parsed.sueldoRegistros
      : [],
    categoriaReglas:
      parsed.categoriaReglas && typeof parsed.categoriaReglas === "object"
        ? parsed.categoriaReglas
        : {},
    configuracion: {
      ...DEFAULT_CONFIG,
      ...(parsed.configuracion && typeof parsed.configuracion === "object"
        ? parsed.configuracion
        : {}),
    },
  };
}

export class FinanceStorage {
  constructor(filePath = process.env.DATA_FILE || DEFAULT_DATA_FILE) {
    this.filePath = path.resolve(filePath);
    this.writeQueue = Promise.resolve();
  }

  async read() {
    try {
      const raw = await fs.readFile(this.filePath, "utf-8");
      return normalizeState(JSON.parse(raw));
    } catch (err) {
      if (err.code === "ENOENT") {
        return structuredClone(INITIAL_STATE);
      }
      throw err;
    }
  }

  async write(nextState) {
    this.writeQueue = this.writeQueue.then(async () => {
      const dir = path.dirname(this.filePath);
      await fs.mkdir(dir, { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, JSON.stringify(nextState, null, 2), "utf-8");
      await fs.rename(tmpPath, this.filePath);
    });
    return this.writeQueue;
  }

  async update(mutator) {
    let result;
    this.writeQueue = this.writeQueue.then(async () => {
      const current = await this.read();
      const updated = (await mutator(current)) || current;
      const dir = path.dirname(this.filePath);
      await fs.mkdir(dir, { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, JSON.stringify(updated, null, 2), "utf-8");
      await fs.rename(tmpPath, this.filePath);
      result = updated;
    });
    await this.writeQueue;
    return result;
  }
}

export class UserAccountStore {
  constructor(baseDir) {
    this.baseDir = path.resolve(baseDir);
    this.usersFile = path.join(this.baseDir, "users.json");
    this.accountsDir = path.join(this.baseDir, "accounts");
    this.userStorages = new Map();
    this.writeQueue = Promise.resolve();
  }

  async readUsers() {
    try {
      const raw = await fs.readFile(this.usersFile, "utf-8");
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed.users) ? parsed.users : [];
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
  }

  async _writeUsers(users) {
    await fs.mkdir(this.baseDir, { recursive: true });
    const tmpPath = `${this.usersFile}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify({ users }, null, 2), "utf-8");
    await fs.rename(tmpPath, this.usersFile);
  }

  async findByEmail(email) {
    const clean = String(email || "").trim().toLowerCase();
    const users = await this.readUsers();
    return users.find((u) => u.email === clean) || null;
  }

  async findById(id) {
    const users = await this.readUsers();
    return users.find((u) => u.id === id) || null;
  }

  async createUser({ nombre, email, passwordHash }) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    let createdUser;

    this.writeQueue = this.writeQueue.then(async () => {
      const users = await this.readUsers();
      if (users.some((u) => u.email === cleanEmail)) {
        const err = new Error("Ya existe una cuenta registrada con ese correo electrónico.");
        err.status = 409;
        throw err;
      }
      createdUser = {
        id: crypto.randomUUID(),
        nombre: String(nombre).trim(),
        email: cleanEmail,
        passwordHash,
        creadoEn: new Date().toISOString(),
      };
      users.push(createdUser);
      await this._writeUsers(users);
    });

    await this.writeQueue;
    return createdUser;
  }

  async updateUser(id, mutator) {
    let updatedUser = null;
    this.writeQueue = this.writeQueue.then(async () => {
      const users = await this.readUsers();
      const user = users.find((u) => u.id === id);
      if (!user) return;
      mutator(user);
      user.actualizadoEn = new Date().toISOString();
      await this._writeUsers(users);
      updatedUser = user;
    });
    await this.writeQueue;
    return updatedUser;
  }

  getUserFinanceStorage(userId) {
    if (!this.userStorages.has(userId)) {
      this.userStorages.set(
        userId,
        new FinanceStorage(path.join(this.accountsDir, `${userId}.json`))
      );
    }
    return this.userStorages.get(userId);
  }
}
