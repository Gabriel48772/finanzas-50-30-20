import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import {
  BUCKETS,
  BUCKET_META,
  DEFAULT_CATEGORY_MAP,
  normalizeCategoryKey,
  resolveCategoryInfo,
} from "./categories.js";
import { hashPassword, TokenManager, verifyPassword } from "./auth.js";
import { UserAccountStore } from "./storage.js";
import {
  allocateSavingsToGoals,
  buildExpenseManagementSummary,
  buildMonthlyTrend,
  calculate503020Plan,
  round2,
} from "./financeEngine.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP_VERSION = "3.0.0";

function parsePositiveAmount(value, fieldName = "monto") {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    const err = new Error(`El campo '${fieldName}' debe ser un número mayor a 0.`);
    err.status = 400;
    throw err;
  }
  return round2(num);
}

function parseDateISO(value) {
  if (!value) {
    return new Date().toISOString().slice(0, 10);
  }
  const str = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const err = new Error("El campo 'fecha' debe tener formato YYYY-MM-DD.");
    err.status = 400;
    throw err;
  }
  return str;
}

function validateOptionalDateFilter(value, fieldName) {
  if (!value) return undefined;
  const str = String(value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const err = new Error(`El parámetro '${fieldName}' debe tener formato YYYY-MM-DD.`);
    err.status = 400;
    throw err;
  }
  return str;
}

function validateOptionalMonthFilter(value) {
  if (!value) return undefined;
  const str = String(value).trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(str)) {
    const err = new Error("El parámetro 'mes' debe tener formato YYYY-MM (ej: 2026-12).");
    err.status = 400;
    throw err;
  }
  return str;
}

function validateBucket(tipo) {
  if (!tipo) return null;
  const valid = Object.values(BUCKETS);
  if (!valid.includes(tipo)) {
    const err = new Error(
      `El campo 'tipo' debe ser uno de: ${valid.join(", ")}.`
    );
    err.status = 400;
    throw err;
  }
  return tipo;
}

function escapeCsvCell(value) {
  const str = String(value ?? "");
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function sanitizeUser(user) {
  return {
    id: user.id,
    nombre: user.nombre,
    email: user.email,
    creadoEn: user.creadoEn,
  };
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || "").trim());
}

export function createApp(options = {}) {
  const dataDir = options.dataDir
    ? path.resolve(options.dataDir)
    : options.dataFile
      ? path.dirname(path.resolve(options.dataFile))
      : path.resolve(process.env.DATA_DIR || path.join(process.cwd(), "data"));

  const userStore = new UserAccountStore(dataDir);
  const tokenManager = new TokenManager(path.join(dataDir, ".auth-secret"));
  const app = express();

  app.use(cors());
  app.use(express.json());
  app.use(express.static(path.resolve(__dirname, "..", "public")));

  async function extractAuthenticatedUser(req) {
    const authHeader = req.headers.authorization || "";
    let token = null;
    if (authHeader.startsWith("Bearer ")) {
      token = authHeader.slice(7).trim();
    } else if (req.query.token) {
      token = String(req.query.token).trim();
    }
    if (!token) return null;
    const payload = await tokenManager.verifyToken(token);
    if (!payload) return null;
    const user = await userStore.findById(payload.sub);
    return user || null;
  }

  async function requireAuth(req, res, next) {
    const user = await extractAuthenticatedUser(req);
    if (!user) {
      return res.status(401).json({
        error: "Debes iniciar sesión o vincular tu cuenta para acceder a tus registros.",
        codigo: "NO_AUTENTICADO",
      });
    }
    req.user = user;
    req.storage = userStore.getUserFinanceStorage(user.id);
    next();
  }

  // Healthcheck & versión pública
  app.get("/api/health", (_req, res) => {
    res.json({
      ok: true,
      servicio: "API de Gestión de Gastos y Método 50/30/20",
      version: APP_VERSION,
      multiusuario: true,
      timestamp: new Date().toISOString(),
    });
  });

  app.get("/api/app/version", (_req, res) => {
    res.json({
      version: APP_VERSION,
      repositorioGithub: process.env.GITHUB_REPO || "Gabriel48772/finanzas-50-30-20",
    });
  });

  // --- Autenticación y vinculación de cuentas ---
  app.post("/api/auth/registro", async (req, res) => {
    const { nombre, email, password } = req.body || {};
    if (!nombre || String(nombre).trim().length < 2) {
      return res.status(400).json({ error: "Debes indicar tu nombre (mínimo 2 caracteres)." });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "Debes indicar un correo electrónico válido." });
    }
    if (!password || String(password).length < 6) {
      return res.status(400).json({ error: "La contraseña debe tener al menos 6 caracteres." });
    }

    const passwordHash = hashPassword(password);
    const user = await userStore.createUser({ nombre, email, passwordHash });
    const token = await tokenManager.signToken({ sub: user.id, email: user.email });

    res.status(201).json({
      mensaje: "Cuenta creada y vinculada correctamente.",
      token,
      usuario: sanitizeUser(user),
    });
  });

  app.post("/api/auth/login", async (req, res) => {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ error: "Debes indicar correo y contraseña." });
    }
    const user = await userStore.findByEmail(email);
    if (!user || !verifyPassword(password, user.passwordHash)) {
      return res.status(401).json({ error: "Correo o contraseña incorrectos." });
    }

    const token = await tokenManager.signToken({ sub: user.id, email: user.email });
    res.json({
      mensaje: `Bienvenido de nuevo, ${user.nombre}.`,
      token,
      usuario: sanitizeUser(user),
    });
  });

  app.get("/api/auth/perfil", requireAuth, async (req, res) => {
    res.json({
      usuario: sanitizeUser(req.user),
    });
  });

  app.patch("/api/auth/perfil", requireAuth, async (req, res) => {
    const { nombre, password } = req.body || {};
    if (nombre !== undefined && String(nombre).trim().length < 2) {
      return res.status(400).json({ error: "El nombre debe tener al menos 2 caracteres." });
    }
    if (password !== undefined && String(password).length < 6) {
      return res.status(400).json({ error: "La contraseña debe tener al menos 6 caracteres." });
    }

    const updated = await userStore.updateUser(req.user.id, (u) => {
      if (nombre !== undefined) u.nombre = String(nombre).trim();
      if (password !== undefined) u.passwordHash = hashPassword(password);
    });

    res.json({
      mensaje: "Perfil actualizado.",
      usuario: sanitizeUser(updated),
    });
  });

  // Listar categorías (público, o con reglas de usuario si está autenticado)
  app.get("/api/categorias", async (req, res) => {
    const user = await extractAuthenticatedUser(req);
    const rules = user
      ? (await userStore.getUserFinanceStorage(user.id).read()).categoriaReglas
      : {};
    const categorias = Object.entries(DEFAULT_CATEGORY_MAP).map(([clave, info]) => ({
      categoria: clave,
      etiqueta: info.etiqueta,
      tipo: rules[clave] || info.tipo,
    }));

    res.json({
      bloques503020: BUCKET_META,
      categoriasSugeridas: categorias,
      reglasPersonalizadas: rules,
    });
  });

  // --- Rutas financieras privadas por cuenta ---
  app.get("/api/configuracion", requireAuth, async (req, res) => {
    const state = await req.storage.read();
    res.json({ configuracion: state.configuracion });
  });

  app.patch("/api/configuracion", requireAuth, async (req, res) => {
    const { moneda, simboloMoneda, umbralGastoHormiga } = req.body || {};
    let updatedConfig;

    await req.storage.update((state) => {
      if (moneda !== undefined) {
        const cleanMoneda = String(moneda).trim().toUpperCase();
        if (!cleanMoneda || cleanMoneda.length > 10) {
          const err = new Error("El campo 'moneda' no es válido.");
          err.status = 400;
          throw err;
        }
        state.configuracion.moneda = cleanMoneda;
      }
      if (simboloMoneda !== undefined) {
        const cleanSimbolo = String(simboloMoneda).trim();
        if (!cleanSimbolo || cleanSimbolo.length > 5) {
          const err = new Error("El campo 'simboloMoneda' no es válido.");
          err.status = 400;
          throw err;
        }
        state.configuracion.simboloMoneda = cleanSimbolo;
      }
      if (umbralGastoHormiga !== undefined) {
        state.configuracion.umbralGastoHormiga = parsePositiveAmount(
          umbralGastoHormiga,
          "umbralGastoHormiga"
        );
      }
      updatedConfig = state.configuracion;
      return state;
    });

    res.json({
      mensaje: "Configuración actualizada.",
      configuracion: updatedConfig,
    });
  });

  app.post("/api/categorias/regla", requireAuth, async (req, res) => {
    const { categoria, tipo } = req.body || {};
    if (!categoria || typeof categoria !== "string") {
      return res.status(400).json({ error: "Debes indicar el nombre de la 'categoria'." });
    }
    const validTipo = validateBucket(tipo);
    if (!validTipo) {
      return res.status(400).json({
        error: `Debes indicar 'tipo' (${Object.values(BUCKETS).join(", ")}).`,
      });
    }

    const key = normalizeCategoryKey(categoria);
    await req.storage.update((state) => {
      state.categoriaReglas[key] = validTipo;
      return state;
    });

    res.json({
      mensaje: `La categoría '${key}' ahora pertenece al bloque '${validTipo}'.`,
      categoria: key,
      tipo: validTipo,
    });
  });

  // Apartado: Especificar manualmente en qué gasto más
  app.get("/api/prioridades-gasto", requireAuth, async (req, res) => {
    const state = await req.storage.read();
    res.json({
      prioridades: state.prioridadesGasto || [],
    });
  });

  const handleSetPrioridades = async (req, res) => {
    const items = req.body?.prioridades;
    if (!Array.isArray(items)) {
      return res.status(400).json({
        error: "Debes enviar un arreglo 'prioridades' con { categoria, peso }.",
      });
    }

    let saved = [];
    await req.storage.update((state) => {
      const merged = new Map();
      for (const raw of items) {
        if (!raw || !raw.categoria || typeof raw.categoria !== "string") {
          const err = new Error("Cada prioridad debe incluir 'categoria'.");
          err.status = 400;
          throw err;
        }
        const pesoNum = Number(raw.peso ?? raw.porcentaje ?? 1);
        if (!Number.isFinite(pesoNum) || pesoNum <= 0) {
          const err = new Error(`El peso para '${raw.categoria}' debe ser mayor a 0.`);
          err.status = 400;
          throw err;
        }
        const explicitTipo = raw.tipo ? validateBucket(raw.tipo) : null;
        const resolved = resolveCategoryInfo(
          raw.categoria,
          state.categoriaReglas,
          explicitTipo
        );
        const existing = merged.get(resolved.categoria);
        merged.set(resolved.categoria, {
          categoria: resolved.categoria,
          etiqueta: resolved.etiqueta,
          tipo: resolved.tipo,
          peso: round2((existing?.peso || 0) + pesoNum),
        });
      }
      state.prioridadesGasto = Array.from(merged.values()).sort((a, b) => b.peso - a.peso);
      saved = state.prioridadesGasto;
      return state;
    });

    res.json({
      mensaje: "Prioridades de en qué gastas más actualizadas.",
      prioridades: saved,
    });
  };
  app.put("/api/prioridades-gasto", requireAuth, handleSetPrioridades);
  app.post("/api/prioridades-gasto", requireAuth, handleSetPrioridades);

  app.delete("/api/prioridades-gasto", requireAuth, async (req, res) => {
    await req.storage.update((state) => {
      state.prioridadesGasto = [];
      return state;
    });
    res.json({
      mensaje: "Prioridades personalizadas eliminadas; se usará el historial real de gastos.",
      prioridades: [],
    });
  });

  // Apartado principal: ¿Cómo gestiono mis gastos y en qué gasto más?
  const handleGestionResumen = async (req, res) => {
    const desde = validateOptionalDateFilter(req.query.desde, "desde");
    const hasta = validateOptionalDateFilter(req.query.hasta, "hasta");
    const mes = validateOptionalMonthFilter(req.query.mes);

    const state = await req.storage.read();
    const resumen = buildExpenseManagementSummary(state, { desde, hasta, mes });
    res.json({
      usuario: sanitizeUser(req.user),
      ...resumen,
    });
  };
  app.get("/api/gestion", requireAuth, handleGestionResumen);
  app.get("/api/resumen", requireAuth, handleGestionResumen);

  // Tendencia mes a mes
  app.get("/api/tendencia-mensual", requireAuth, async (req, res) => {
    const state = await req.storage.read();
    const meses = buildMonthlyTrend(state);
    res.json({
      cantidadMeses: meses.length,
      meses,
    });
  });

  // Calculadora / Simulador del Método 50/30/20
  const handleSimular503020 = async (req, res) => {
    const rawMonto = req.method === "GET" ? req.query.monto : req.body?.monto;
    const frecuencia =
      (req.method === "GET" ? req.query.frecuencia : req.body?.frecuencia) || "mensual";
    const monto = parsePositiveAmount(rawMonto, "monto");

    if (!["mensual", "quincenal", "semanal"].includes(frecuencia)) {
      return res.status(400).json({
        error: "El campo 'frecuencia' debe ser 'mensual', 'quincenal' o 'semanal'.",
      });
    }

    const state = await req.storage.read();
    const plan = calculate503020Plan(monto, state, { frecuencia });
    res.json(plan);
  };
  app.get("/api/metodo-50-30-20/calcular", requireAuth, handleSimular503020);
  app.post("/api/metodo-50-30-20/calcular", requireAuth, handleSimular503020);

  // Pagos e ingresos
  app.get("/api/ingresos", requireAuth, async (req, res) => {
    const state = await req.storage.read();
    const ingresos = [...state.ingresos].sort((a, b) =>
      String(b.fecha).localeCompare(String(a.fecha))
    );
    res.json({
      totalIngresos: round2(ingresos.reduce((acc, i) => acc + i.monto, 0)),
      cantidad: ingresos.length,
      ingresos,
    });
  });

  app.post("/api/ingresos", requireAuth, async (req, res) => {
    const { monto, descripcion, fecha, frecuencia, autoApartar20 = false } = req.body || {};
    const montoValido = parsePositiveAmount(monto, "monto");
    const fechaValida = parseDateISO(fecha);
    const freq = frecuencia || "mensual";

    if (!["mensual", "quincenal", "semanal"].includes(freq)) {
      return res.status(400).json({
        error: "El campo 'frecuencia' debe ser 'mensual', 'quincenal' o 'semanal'.",
      });
    }

    let ingresoCreado;
    let plan503020;
    let estadoActualizado;
    let ahorroAplicado = null;

    await req.storage.update((state) => {
      plan503020 = calculate503020Plan(montoValido, state, { frecuencia: freq });
      ingresoCreado = {
        id: crypto.randomUUID(),
        monto: montoValido,
        descripcion: descripcion ? String(descripcion).trim() : "Pago recibido",
        fecha: fechaValida,
        frecuencia: freq,
        distribucion503020: {
          necesidades: plan503020.division.necesidades.montoAsignado,
          deseos: plan503020.division.deseos.montoAsignado,
          ahorro: plan503020.division.ahorro.montoAsignado,
        },
        creadoEn: new Date().toISOString(),
      };
      state.ingresos.push(ingresoCreado);

      if (autoApartar20 === true) {
        const ahorro20 = plan503020.division.ahorro.montoAsignado;
        const alloc = allocateSavingsToGoals(ahorro20, state.metasAhorro);
        const aportesMetas = [];

        for (const item of alloc.distribucionMetas) {
          const meta = state.metasAhorro.find((m) => m.id === item.metaId);
          if (meta) {
            meta.montoActual = round2((meta.montoActual || 0) + item.montoSugerido);
            aportesMetas.push({
              metaId: meta.id,
              nombre: meta.nombre,
              montoAportado: item.montoSugerido,
              nuevoTotal: meta.montoActual,
            });
          }
        }

        let ahorroDirectoRegistrado = 0;
        if (alloc.fondoEmergenciaYAhorroLibre > 0) {
          ahorroDirectoRegistrado = alloc.fondoEmergenciaYAhorroLibre;
          state.gastos.push({
            id: crypto.randomUUID(),
            monto: ahorroDirectoRegistrado,
            categoria: "ahorro",
            etiqueta: "Ahorro General",
            tipo: BUCKETS.AHORRO,
            descripcion: `Ahorro automático 20% (${ingresoCreado.descripcion})`,
            fecha: fechaValida,
            creadoEn: new Date().toISOString(),
          });
        }

        ahorroAplicado = {
          totalApartado: ahorro20,
          aportesMetas,
          ahorroDirectoReserva: ahorroDirectoRegistrado,
        };
      }

      estadoActualizado = buildExpenseManagementSummary(state);
      return state;
    });

    res.status(201).json({
      mensaje: "Pago registrado y distribuido con el método 50/30/20.",
      ingreso: ingresoCreado,
      planGuiado503020: plan503020,
      ahorroAplicadoAutomaticamente: ahorroAplicado,
      estadoPresupuestoGeneral: estadoActualizado.estadoMetodo503020,
    });
  });

  app.delete("/api/ingresos/:id", requireAuth, async (req, res) => {
    let deleted = null;
    await req.storage.update((state) => {
      const idx = state.ingresos.findIndex((i) => i.id === req.params.id);
      if (idx !== -1) {
        [deleted] = state.ingresos.splice(idx, 1);
      }
      return state;
    });

    if (!deleted) {
      return res.status(404).json({ error: "Ingreso no encontrado." });
    }
    res.json({ mensaje: "Ingreso eliminado.", ingreso: deleted });
  });

  // CRUD de Gastos
  app.get("/api/gastos", requireAuth, async (req, res) => {
    const { categoria, tipo } = req.query;
    const desde = validateOptionalDateFilter(req.query.desde, "desde");
    const hasta = validateOptionalDateFilter(req.query.hasta, "hasta");
    const mes = validateOptionalMonthFilter(req.query.mes);

    const state = await req.storage.read();

    let gastos = state.gastos.map((g) => {
      const resolved = resolveCategoryInfo(g.categoria, state.categoriaReglas, g.tipo);
      return {
        ...g,
        categoria: resolved.categoria,
        etiqueta: resolved.etiqueta,
        tipo: resolved.tipo,
      };
    });

    if (categoria) {
      const catNorm = normalizeCategoryKey(String(categoria));
      gastos = gastos.filter((g) => g.categoria === catNorm);
    }
    if (tipo) {
      validateBucket(String(tipo));
      gastos = gastos.filter((g) => g.tipo === tipo);
    }
    if (mes) {
      gastos = gastos.filter((g) => String(g.fecha || "").startsWith(mes));
    }
    if (desde) {
      gastos = gastos.filter((g) => g.fecha >= desde);
    }
    if (hasta) {
      gastos = gastos.filter((g) => g.fecha <= hasta);
    }

    gastos.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));

    res.json({
      total: round2(gastos.reduce((acc, g) => acc + g.monto, 0)),
      cantidad: gastos.length,
      gastos,
    });
  });

  app.post("/api/gastos", requireAuth, async (req, res) => {
    const { monto, categoria, descripcion, fecha, tipo } = req.body || {};
    const montoValido = parsePositiveAmount(monto, "monto");
    const fechaValida = parseDateISO(fecha);
    const tipoExplicito = validateBucket(tipo);

    if (!categoria || typeof categoria !== "string" || !categoria.trim()) {
      return res.status(400).json({
        error: "Debes indicar una 'categoria' (ej: pasaje, comida, entretenimiento, otros).",
      });
    }

    let gastoCreado;
    let estadoActualizado;

    await req.storage.update((state) => {
      const resolved = resolveCategoryInfo(
        categoria,
        state.categoriaReglas,
        tipoExplicito
      );
      gastoCreado = {
        id: crypto.randomUUID(),
        monto: montoValido,
        categoria: resolved.categoria,
        etiqueta: resolved.etiqueta,
        tipo: resolved.tipo,
        descripcion: descripcion ? String(descripcion).trim() : "",
        fecha: fechaValida,
        creadoEn: new Date().toISOString(),
      };
      state.gastos.push(gastoCreado);
      estadoActualizado = buildExpenseManagementSummary(state);
      return state;
    });

    res.status(201).json({
      mensaje: `Gasto registrado en '${gastoCreado.etiqueta}' (${gastoCreado.tipo}).`,
      gasto: gastoCreado,
      impactoBloque: estadoActualizado.estadoMetodo503020[gastoCreado.tipo],
      controlDiario: estadoActualizado.controlAntiGastoDiario,
      recomendaciones: estadoActualizado.recomendaciones,
    });
  });

  app.patch("/api/gastos/:id", requireAuth, async (req, res) => {
    const { monto, categoria, descripcion, fecha, tipo } = req.body || {};
    let updatedGasto = null;

    await req.storage.update((state) => {
      const gasto = state.gastos.find((g) => g.id === req.params.id);
      if (!gasto) return state;

      if (monto !== undefined) {
        gasto.monto = parsePositiveAmount(monto, "monto");
      }
      if (fecha !== undefined) {
        gasto.fecha = parseDateISO(fecha);
      }
      if (descripcion !== undefined) {
        gasto.descripcion = String(descripcion).trim();
      }
      const nextTipo = tipo !== undefined ? validateBucket(tipo) : gasto.tipo;
      const nextCat = categoria !== undefined ? String(categoria) : gasto.categoria;
      const resolved = resolveCategoryInfo(nextCat, state.categoriaReglas, nextTipo);

      gasto.categoria = resolved.categoria;
      gasto.etiqueta = resolved.etiqueta;
      gasto.tipo = resolved.tipo;
      gasto.actualizadoEn = new Date().toISOString();

      updatedGasto = gasto;
      return state;
    });

    if (!updatedGasto) {
      return res.status(404).json({ error: "Gasto no encontrado." });
    }
    res.json({ mensaje: "Gasto actualizado.", gasto: updatedGasto });
  });

  app.delete("/api/gastos/:id", requireAuth, async (req, res) => {
    let deleted = null;
    await req.storage.update((state) => {
      const idx = state.gastos.findIndex((g) => g.id === req.params.id);
      if (idx !== -1) {
        [deleted] = state.gastos.splice(idx, 1);
      }
      return state;
    });

    if (!deleted) {
      return res.status(404).json({ error: "Gasto no encontrado." });
    }
    res.json({ mensaje: "Gasto eliminado.", gasto: deleted });
  });

  // Gastos Fijos / Recurrentes
  app.get("/api/gastos-recurrentes", requireAuth, async (req, res) => {
    const state = await req.storage.read();
    const resumen = buildExpenseManagementSummary(state);
    res.json(resumen.compromisosRecurrentes);
  });

  app.post("/api/gastos-recurrentes", requireAuth, async (req, res) => {
    const {
      nombre,
      monto,
      categoria,
      frecuencia = "mensual",
      tipo,
    } = req.body || {};

    if (!nombre || typeof nombre !== "string" || !nombre.trim()) {
      return res.status(400).json({ error: "Debes indicar el 'nombre' del gasto recurrente." });
    }
    if (!categoria || typeof categoria !== "string" || !categoria.trim()) {
      return res.status(400).json({ error: "Debes indicar una 'categoria'." });
    }
    if (!["diario", "semanal", "quincenal", "mensual"].includes(frecuencia)) {
      return res.status(400).json({
        error: "La 'frecuencia' debe ser 'diario', 'semanal', 'quincenal' o 'mensual'.",
      });
    }

    const montoValido = parsePositiveAmount(monto, "monto");
    const tipoExplicito = validateBucket(tipo);

    let creado;
    await req.storage.update((state) => {
      const resolved = resolveCategoryInfo(categoria, state.categoriaReglas, tipoExplicito);
      creado = {
        id: crypto.randomUUID(),
        nombre: nombre.trim(),
        monto: montoValido,
        categoria: resolved.categoria,
        etiqueta: resolved.etiqueta,
        tipo: resolved.tipo,
        frecuencia,
        activo: true,
        creadoEn: new Date().toISOString(),
      };
      state.gastosRecurrentes.push(creado);
      return state;
    });

    res.status(201).json({
      mensaje: "Gasto recurrente creado.",
      gastoRecurrente: creado,
    });
  });

  app.post("/api/gastos-recurrentes/:id/registrar", requireAuth, async (req, res) => {
    const fechaValida = parseDateISO(req.body?.fecha);
    let gastoCreado = null;

    await req.storage.update((state) => {
      const rec = state.gastosRecurrentes.find((r) => r.id === req.params.id);
      if (!rec) return state;

      const resolved = resolveCategoryInfo(rec.categoria, state.categoriaReglas, rec.tipo);
      gastoCreado = {
        id: crypto.randomUUID(),
        monto: rec.monto,
        categoria: resolved.categoria,
        etiqueta: resolved.etiqueta,
        tipo: resolved.tipo,
        descripcion: `${rec.nombre} (recurrente ${rec.frecuencia})`,
        fecha: fechaValida,
        recurrenteId: rec.id,
        creadoEn: new Date().toISOString(),
      };
      state.gastos.push(gastoCreado);
      return state;
    });

    if (!gastoCreado) {
      return res.status(404).json({ error: "Gasto recurrente no encontrado." });
    }
    res.status(201).json({
      mensaje: "Gasto recurrente aplicado al registro de gastos.",
      gasto: gastoCreado,
    });
  });

  app.delete("/api/gastos-recurrentes/:id", requireAuth, async (req, res) => {
    let deleted = null;
    await req.storage.update((state) => {
      const idx = state.gastosRecurrentes.findIndex((r) => r.id === req.params.id);
      if (idx !== -1) {
        [deleted] = state.gastosRecurrentes.splice(idx, 1);
      }
      return state;
    });

    if (!deleted) {
      return res.status(404).json({ error: "Gasto recurrente no encontrado." });
    }
    res.json({ mensaje: "Gasto recurrente eliminado.", gastoRecurrente: deleted });
  });

  // Metas de ahorro a futuro
  app.get("/api/metas-ahorro", requireAuth, async (req, res) => {
    const state = await req.storage.read();
    const metas = state.metasAhorro.map((m) => ({
      ...m,
      progresoPorcentaje:
        m.montoObjetivo > 0
          ? Math.min(100, round2((m.montoActual / m.montoObjetivo) * 100))
          : 0,
      faltante: Math.max(0, round2(m.montoObjetivo - m.montoActual)),
    }));
    res.json({ metas });
  });

  app.post("/api/metas-ahorro", requireAuth, async (req, res) => {
    const { nombre, montoObjetivo, montoInicial = 0, fechaLimite = null } = req.body || {};
    if (!nombre || typeof nombre !== "string" || !nombre.trim()) {
      return res.status(400).json({ error: "Debes indicar el 'nombre' de la meta de ahorro." });
    }
    const objetivo = parsePositiveAmount(montoObjetivo, "montoObjetivo");
    const inicial = Number(montoInicial);
    if (!Number.isFinite(inicial) || inicial < 0) {
      return res.status(400).json({ error: "El campo 'montoInicial' no puede ser negativo." });
    }

    let nuevaMeta;
    await req.storage.update((state) => {
      nuevaMeta = {
        id: crypto.randomUUID(),
        nombre: nombre.trim(),
        montoObjetivo: objetivo,
        montoActual: round2(inicial),
        fechaLimite: fechaLimite ? parseDateISO(fechaLimite) : null,
        creadaEn: new Date().toISOString(),
      };
      state.metasAhorro.push(nuevaMeta);
      return state;
    });

    res.status(201).json({
      mensaje: "Meta de ahorro creada.",
      meta: nuevaMeta,
    });
  });

  app.patch("/api/metas-ahorro/:id", requireAuth, async (req, res) => {
    const { nombre, montoObjetivo, fechaLimite } = req.body || {};
    let updatedMeta = null;

    await req.storage.update((state) => {
      const meta = state.metasAhorro.find((m) => m.id === req.params.id);
      if (!meta) return state;

      if (nombre !== undefined) {
        if (!String(nombre).trim()) {
          const err = new Error("El 'nombre' no puede estar vacío.");
          err.status = 400;
          throw err;
        }
        meta.nombre = String(nombre).trim();
      }
      if (montoObjetivo !== undefined) {
        meta.montoObjetivo = parsePositiveAmount(montoObjetivo, "montoObjetivo");
      }
      if (fechaLimite !== undefined) {
        meta.fechaLimite = fechaLimite ? parseDateISO(fechaLimite) : null;
      }

      updatedMeta = {
        ...meta,
        progresoPorcentaje: Math.min(
          100,
          round2((meta.montoActual / meta.montoObjetivo) * 100)
        ),
        faltante: Math.max(0, round2(meta.montoObjetivo - meta.montoActual)),
      };
      return state;
    });

    if (!updatedMeta) {
      return res.status(404).json({ error: "Meta de ahorro no encontrada." });
    }
    res.json({ mensaje: "Meta de ahorro actualizada.", meta: updatedMeta });
  });

  app.post("/api/metas-ahorro/:id/aportar", requireAuth, async (req, res) => {
    const montoAporte = parsePositiveAmount(req.body?.monto, "monto");
    let metaActualizada = null;

    await req.storage.update((state) => {
      const meta = state.metasAhorro.find((m) => m.id === req.params.id);
      if (!meta) return state;
      meta.montoActual = round2((meta.montoActual || 0) + montoAporte);
      metaActualizada = {
        ...meta,
        progresoPorcentaje: Math.min(
          100,
          round2((meta.montoActual / meta.montoObjetivo) * 100)
        ),
        faltante: Math.max(0, round2(meta.montoObjetivo - meta.montoActual)),
      };
      return state;
    });

    if (!metaActualizada) {
      return res.status(404).json({ error: "Meta de ahorro no encontrada." });
    }
    res.json({
      mensaje: `Aporte de ${montoAporte} registrado en '${metaActualizada.nombre}'.`,
      meta: metaActualizada,
    });
  });

  app.delete("/api/metas-ahorro/:id", requireAuth, async (req, res) => {
    let deleted = null;
    await req.storage.update((state) => {
      const idx = state.metasAhorro.findIndex((m) => m.id === req.params.id);
      if (idx !== -1) {
        [deleted] = state.metasAhorro.splice(idx, 1);
      }
      return state;
    });

    if (!deleted) {
      return res.status(404).json({ error: "Meta de ahorro no encontrada." });
    }
    res.json({ mensaje: "Meta de ahorro eliminada.", meta: deleted });
  });

  // --- Apartado Sueldo y Guardias (estilo Notion) ---
  const GUARDIA_TIPOS = [
    "Guardia de fin de semana",
    "Guardia nocturna",
    "Guardia completa",
    "Horas extras",
    "Actividad especial",
    "BONO",
    "SUELDO",
    "CESTA TICKET",
  ];

  function buildSueldoResponse(state, mesFilter) {
    const allRows = state.sueldoRegistros || [];
    const mesesSet = new Set(allRows.map((r) => r.mes).filter(Boolean));
    const rows = mesFilter ? allRows.filter((r) => r.mes === mesFilter) : allRows;

    const sorted = [...rows].sort((a, b) => {
      if (a.fechaInicio && b.fechaInicio) {
        return a.fechaInicio.localeCompare(b.fechaInicio);
      }
      if (a.fechaInicio) return -1;
      if (b.fechaInicio) return 1;
      return String(a.creadoEn || "").localeCompare(String(b.creadoEn || ""));
    });

    const sumaGuardias = round2(sorted.reduce((acc, r) => acc + (Number(r.guardiasMonto) || 0), 0));
    const sumaSueldo1 = round2(sorted.reduce((acc, r) => acc + (Number(r.sueldo1) || 0), 0));
    const sumaSueldo2 = round2(sorted.reduce((acc, r) => acc + (Number(r.sueldo2) || 0), 0));
    const totalPagado = round2(
      sorted
        .filter((r) => r.pagado === "PAGADO")
        .reduce((acc, r) => acc + (Number(r.guardiasMonto) || 0), 0)
    );
    const totalEnEspera = round2(sumaGuardias - totalPagado);

    return {
      mes: mesFilter || null,
      tiposGuardia: GUARDIA_TIPOS,
      mesesDisponibles: Array.from(mesesSet).sort().reverse(),
      registros: sorted,
      totales: {
        cantidad: sorted.length,
        sumaGuardias,
        sumaSueldo1,
        sumaSueldo2,
        totalPagado,
        totalEnEspera,
      },
    };
  }

  app.get("/api/sueldo", requireAuth, async (req, res) => {
    const mes = validateOptionalMonthFilter(req.query.mes);
    const state = await req.storage.read();
    res.json(buildSueldoResponse(state, mes));
  });

  app.post("/api/sueldo", requireAuth, async (req, res) => {
    const {
      mes,
      guardia = "",
      fechaInicio = null,
      fechaFin = null,
      guardiasMonto = 0,
      sueldo1,
      sueldo2 = 0,
      pagado = "EN ESPERA",
      nombre = "",
    } = req.body || {};

    if (guardia !== "" && !GUARDIA_TIPOS.includes(guardia)) {
      return res.status(400).json({
        error: `El campo 'guardia' debe ser uno de: ${GUARDIA_TIPOS.join(", ")}.`,
      });
    }
    if (!["EN ESPERA", "PAGADO"].includes(pagado)) {
      return res.status(400).json({ error: "El campo 'pagado' debe ser 'EN ESPERA' o 'PAGADO'." });
    }

    const start = fechaInicio ? parseDateISO(fechaInicio) : null;
    const end = fechaFin ? parseDateISO(fechaFin) : null;
    if (start && end && end < start) {
      return res.status(400).json({ error: "La fecha fin no puede ser anterior a la fecha inicio." });
    }

    const mesValido =
      validateOptionalMonthFilter(mes) ||
      (start ? start.slice(0, 7) : new Date().toISOString().slice(0, 7));

    const montoNum = Number(guardiasMonto ?? 0);
    if (!Number.isFinite(montoNum) || montoNum < 0) {
      return res.status(400).json({ error: "El campo 'guardiasMonto' debe ser mayor o igual a 0." });
    }
    const montoTotal = round2(montoNum);
    const s2 = round2(Math.max(0, Number(sueldo2) || 0));
    const s1 =
      sueldo1 !== undefined && sueldo1 !== "" && sueldo1 !== null
        ? round2(Math.max(0, Number(sueldo1) || 0))
        : round2(Math.max(0, montoTotal - s2));

    let creado;
    let resumenSueldo;
    await req.storage.update((state) => {
      creado = {
        id: crypto.randomUUID(),
        mes: mesValido,
        guardia,
        fechaInicio: start,
        fechaFin: end,
        guardiasMonto: montoTotal,
        sueldo1: s1,
        sueldo2: s2,
        pagado,
        nombre: String(nombre || "").trim(),
        creadoEn: new Date().toISOString(),
      };
      state.sueldoRegistros.push(creado);
      resumenSueldo = buildSueldoResponse(state, mesValido);
      return state;
    });

    res.status(201).json({
      mensaje: `Registro agregado a Sueldo ${mesValido}.`,
      registro: creado,
      ...resumenSueldo,
    });
  });

  app.patch("/api/sueldo/:id", requireAuth, async (req, res) => {
    const body = req.body || {};
    let updated = null;

    await req.storage.update((state) => {
      const reg = state.sueldoRegistros.find((r) => r.id === req.params.id);
      if (!reg) return state;

      if (body.guardia !== undefined) {
        if (body.guardia !== "" && !GUARDIA_TIPOS.includes(body.guardia)) {
          const err = new Error(`Guardia inválida: ${body.guardia}`);
          err.status = 400;
          throw err;
        }
        reg.guardia = body.guardia;
      }
      if (body.pagado !== undefined) {
        if (!["EN ESPERA", "PAGADO"].includes(body.pagado)) {
          const err = new Error("El campo 'pagado' debe ser 'EN ESPERA' o 'PAGADO'.");
          err.status = 400;
          throw err;
        }
        reg.pagado = body.pagado;
      }
      if (body.fechaInicio !== undefined) {
        reg.fechaInicio = body.fechaInicio ? parseDateISO(body.fechaInicio) : null;
      }
      if (body.fechaFin !== undefined) {
        reg.fechaFin = body.fechaFin ? parseDateISO(body.fechaFin) : null;
      }
      if (reg.fechaInicio && reg.fechaFin && reg.fechaFin < reg.fechaInicio) {
        const err = new Error("La fecha fin no puede ser anterior a la fecha inicio.");
        err.status = 400;
        throw err;
      }
      if (body.guardiasMonto !== undefined) {
        const m = Number(body.guardiasMonto);
        if (!Number.isFinite(m) || m < 0) {
          const err = new Error("El campo 'guardiasMonto' debe ser mayor o igual a 0.");
          err.status = 400;
          throw err;
        }
        reg.guardiasMonto = round2(m);
      }
      if (body.sueldo1 !== undefined) {
        reg.sueldo1 = round2(Math.max(0, Number(body.sueldo1) || 0));
      }
      if (body.sueldo2 !== undefined) {
        reg.sueldo2 = round2(Math.max(0, Number(body.sueldo2) || 0));
      }
      if (body.nombre !== undefined) {
        reg.nombre = String(body.nombre || "").trim();
      }
      reg.actualizadoEn = new Date().toISOString();
      updated = reg;
      return state;
    });

    if (!updated) {
      return res.status(404).json({ error: "Registro de sueldo no encontrado." });
    }
    res.json({ mensaje: "Registro actualizado.", registro: updated });
  });

  app.delete("/api/sueldo/:id", requireAuth, async (req, res) => {
    let deleted = null;
    await req.storage.update((state) => {
      const idx = state.sueldoRegistros.findIndex((r) => r.id === req.params.id);
      if (idx !== -1) {
        [deleted] = state.sueldoRegistros.splice(idx, 1);
      }
      return state;
    });

    if (!deleted) {
      return res.status(404).json({ error: "Registro de sueldo no encontrado." });
    }
    res.json({ mensaje: "Registro de sueldo eliminado.", registro: deleted });
  });

  app.post("/api/sueldo/cobrar", requireAuth, async (req, res) => {
    const {
      mes,
      bloque = "sueldo1",
      autoApartar20 = true,
      marcarPagado = true,
    } = req.body || {};

    const mesValido = validateOptionalMonthFilter(mes) || new Date().toISOString().slice(0, 7);
    if (!["sueldo1", "sueldo2", "total"].includes(bloque)) {
      return res.status(400).json({ error: "El campo 'bloque' debe ser 'sueldo1', 'sueldo2' o 'total'." });
    }

    let montoCobrado = 0;
    let ingresoCreado;
    let plan503020;

    await req.storage.update((state) => {
      const rows = (state.sueldoRegistros || []).filter((r) => r.mes === mesValido);
      const getVal = (r) =>
        bloque === "sueldo1"
          ? Number(r.sueldo1) || 0
          : bloque === "sueldo2"
            ? Number(r.sueldo2) || 0
            : Number(r.guardiasMonto) || 0;

      const rowsConMonto = rows.filter((r) => getVal(r) > 0);
      montoCobrado = round2(rowsConMonto.reduce((acc, r) => acc + getVal(r), 0));

      if (montoCobrado <= 0) {
        const err = new Error(`No hay monto acumulado en '${bloque}' para ${mesValido}.`);
        err.status = 400;
        throw err;
      }

      const freq = bloque === "total" ? "mensual" : "quincenal";
      plan503020 = calculate503020Plan(montoCobrado, state, { frecuencia: freq });
      const labelBloque = bloque === "sueldo1" ? "Sueldo 1" : bloque === "sueldo2" ? "Sueldo 2" : "Sueldo Total";
      const fechaHoy = new Date().toISOString().slice(0, 10);

      ingresoCreado = {
        id: crypto.randomUUID(),
        monto: montoCobrado,
        descripcion: `${labelBloque} (${mesValido})`,
        fecha: fechaHoy,
        frecuencia: freq,
        distribucion503020: {
          necesidades: plan503020.division.necesidades.montoAsignado,
          deseos: plan503020.division.deseos.montoAsignado,
          ahorro: plan503020.division.ahorro.montoAsignado,
        },
        creadoEn: new Date().toISOString(),
      };
      state.ingresos.push(ingresoCreado);

      if (autoApartar20 === true) {
        const ahorro20 = plan503020.division.ahorro.montoAsignado;
        const alloc = allocateSavingsToGoals(ahorro20, state.metasAhorro);
        for (const item of alloc.distribucionMetas) {
          const meta = state.metasAhorro.find((m) => m.id === item.metaId);
          if (meta) meta.montoActual = round2((meta.montoActual || 0) + item.montoSugerido);
        }
        if (alloc.fondoEmergenciaYAhorroLibre > 0) {
          state.gastos.push({
            id: crypto.randomUUID(),
            monto: alloc.fondoEmergenciaYAhorroLibre,
            categoria: "ahorro",
            etiqueta: "Ahorro General",
            tipo: BUCKETS.AHORRO,
            descripcion: `Ahorro automático 20% (${ingresoCreado.descripcion})`,
            fecha: fechaHoy,
            creadoEn: new Date().toISOString(),
          });
        }
      }

      if (marcarPagado === true && bloque === "total") {
        for (const r of rowsConMonto) r.pagado = "PAGADO";
      }
      return state;
    });

    res.status(201).json({
      mensaje: `Cobro de ${montoCobrado} enviado al método 50/30/20.`,
      ingreso: ingresoCreado,
      planGuiado503020: plan503020,
    });
  });

  // Exportar respaldo por usuario
  app.get("/api/exportar", requireAuth, async (req, res) => {
    const formato = String(req.query.formato || "json").toLowerCase();
    const state = await req.storage.read();

    if (formato === "csv") {
      const rows = [["tipo_movimiento", "fecha", "categoria", "bloque_50_30_20", "monto", "descripcion"]];
      for (const ing of state.ingresos) {
        rows.push(["ingreso", ing.fecha, "pago_recibido", "ingreso", ing.monto, ing.descripcion]);
      }
      for (const g of state.gastos) {
        const resolved = resolveCategoryInfo(g.categoria, state.categoriaReglas, g.tipo);
        rows.push(["gasto", g.fecha, resolved.categoria, resolved.tipo, g.monto, g.descripcion]);
      }
      const csv = "\uFEFF" + rows.map((r) => r.map(escapeCsvCell).join(",")).join("\r\n");
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", 'attachment; filename="finanzas-export.csv"');
      return res.send(csv);
    }

    if (formato === "json") {
      res.setHeader("Content-Disposition", 'attachment; filename="finanzas-backup.json"');
      return res.json(state);
    }

    return res.status(400).json({ error: "Formato no soportado. Usa 'json' o 'csv'." });
  });

  // Reiniciar datos de la cuenta desde cero
  app.post("/api/reiniciar", requireAuth, async (req, res) => {
    const alcance = String(req.body?.alcance || "ingresos").toLowerCase();
    if (!["ingresos", "todo"].includes(alcance)) {
      return res.status(400).json({
        error: "El campo 'alcance' debe ser 'ingresos' o 'todo'.",
      });
    }

    await req.storage.update((state) => {
      state.ingresos = [];
      if (alcance === "todo") {
        state.gastos = [];
        state.metasAhorro = [];
        state.gastosRecurrentes = [];
        state.prioridadesGasto = [];
        state.sueldoRegistros = [];
      }
      return state;
    });

    res.json({
      mensaje:
        alcance === "ingresos"
          ? "Pagos e ingresos reiniciados a 0. Ya puedes probar un nuevo monto de pago."
          : "Todos los datos de tu cuenta (pagos, gastos, metas y prioridades) fueron reiniciados a 0.",
      alcance,
    });
  });

  // Manejo centralizado de errores
  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({
      error: err.message || "Error interno del servidor.",
    });
  });

  return app;
}
