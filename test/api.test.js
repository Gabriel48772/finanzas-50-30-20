import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/app.js";

describe("API Multiusuario de Finanzas y Método 50/30/20", () => {
  let server;
  let baseUrl;
  let tmpDir;
  let tokenA;
  let tokenB;

  before(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "finanzas-auth-test-"));
    const app = createApp({ dataDir: tmpDir });
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (tmpDir) {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  async function request(route, options = {}, token = null) {
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;

    const res = await fetch(`${baseUrl}${route}`, { ...options, headers });
    const text = await res.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    return { status: res.status, body, headers: res.headers };
  }

  it("exige autenticación y permite registrar, iniciar sesión y aislar cuentas por usuario", async () => {
    const health = await request("/api/health");
    assert.equal(health.status, 200);
    assert.equal(health.body.multiusuario, true);

    const unauth = await request("/api/gestion");
    assert.equal(unauth.status, 401);

    // Registrar Usuario A
    const regA = await request("/api/auth/registro", {
      method: "POST",
      body: JSON.stringify({
        nombre: "Gabriel",
        email: "gabriel@ejemplo.com",
        password: "clave-segura-123",
      }),
    });
    assert.equal(regA.status, 201);
    assert.ok(regA.body.token);
    tokenA = regA.body.token;

    // Registrar Usuario B
    const regB = await request("/api/auth/registro", {
      method: "POST",
      body: JSON.stringify({
        nombre: "Maria",
        email: "maria@ejemplo.com",
        password: "otra-clave-456",
      }),
    });
    assert.equal(regB.status, 201);
    tokenB = regB.body.token;

    // Login Usuario A
    const loginA = await request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        email: "gabriel@ejemplo.com",
        password: "clave-segura-123",
      }),
    });
    assert.equal(loginA.status, 200);
    assert.equal(loginA.body.usuario.nombre, "Gabriel");

    // Registrar gasto solo en cuenta A
    const gastoA = await request(
      "/api/gastos",
      {
        method: "POST",
        body: JSON.stringify({ monto: 300, categoria: "comida", fecha: "2026-12-01" }),
      },
      tokenA
    );
    assert.equal(gastoA.status, 201);

    // Verificar que Usuario B sigue en 0 (aislamiento completo)
    const gestionB = await request("/api/gestion", {}, tokenB);
    assert.equal(gestionB.status, 200);
    assert.equal(gestionB.body.usuario.nombre, "Maria");
    assert.equal(gestionB.body.resumenGeneral.totalGastadoEnConsumo, 0);
  });

  it("registra gastos, detecta gastos hormiga y calcula 50/30/20 guiado para la cuenta A", async () => {
    const cfg = await request(
      "/api/configuracion",
      {
        method: "PATCH",
        body: JSON.stringify({ moneda: "VES", simboloMoneda: "Bs", umbralGastoHormiga: 20 }),
      },
      tokenA
    );
    assert.equal(cfg.status, 200);

    await request(
      "/api/gastos",
      { method: "POST", body: JSON.stringify({ monto: 100, categoria: "transporte", fecha: "2026-12-02" }) },
      tokenA
    );
    await request(
      "/api/gastos",
      { method: "POST", body: JSON.stringify({ monto: 10, categoria: "entretenimiento", fecha: "2026-12-02" }) },
      tokenA
    );
    await request(
      "/api/gastos",
      { method: "POST", body: JSON.stringify({ monto: 15, categoria: "entretenimiento", fecha: "2026-12-03" }) },
      tokenA
    );

    const metaRes = await request(
      "/api/metas-ahorro",
      { method: "POST", body: JSON.stringify({ nombre: "Fondo futuro", montoObjetivo: 1000 }) },
      tokenA
    );
    assert.equal(metaRes.status, 201);

    const pagoRes = await request(
      "/api/ingresos",
      {
        method: "POST",
        body: JSON.stringify({
          monto: 1000,
          descripcion: "Quincena",
          frecuencia: "quincenal",
          fecha: "2026-12-03",
          autoApartar20: true,
        }),
      },
      tokenA
    );
    assert.equal(pagoRes.status, 201);
    assert.equal(pagoRes.body.planGuiado503020.division.necesidades.montoAsignado, 500);
    assert.equal(pagoRes.body.planGuiado503020.division.deseos.montoAsignado, 300);
    assert.equal(pagoRes.body.planGuiado503020.division.ahorro.montoAsignado, 200);
    assert.equal(pagoRes.body.ahorroAplicadoAutomaticamente.totalApartado, 200);

    const gestionA = await request("/api/gestion?mes=2026-12", {}, tokenA);
    assert.equal(gestionA.body.resumenGeneral.totalGastadoEnConsumo, 425);
    assert.equal(gestionA.body.comoGestionoMisGastos.categoriaMayorGasto.categoria, "comida");
    assert.equal(gestionA.body.analisisGastosHormiga.cantidadMovimientos, 2);
  });

  it("soporta prioridades manuales, gastos recurrentes, exportación CSV y reinicio sin afectar otras cuentas", async () => {
    const prio = await request(
      "/api/prioridades-gasto",
      {
        method: "PUT",
        body: JSON.stringify({
          prioridades: [
            { categoria: "comida", peso: 60 },
            { categoria: "pasaje", peso: 40 },
          ],
        }),
      },
      tokenA
    );
    assert.equal(prio.status, 200);

    const sim = await request("/api/metodo-50-30-20/calcular?monto=1000", {}, tokenA);
    assert.equal(sim.body.division.necesidades.fuentePesos, "prioridad_usuario");
    assert.equal(
      sim.body.division.necesidades.asignacionPorCategoria.find((c) => c.categoria === "comida").montoAsignado,
      300
    );

    const csvRes = await request(`/api/exportar?formato=csv&token=${encodeURIComponent(tokenA)}`);
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.headers.get("content-type"), /text\/csv/);

    // Cuenta B también crea una meta y verifica que el reinicio de A no la borra
    await request(
      "/api/metas-ahorro",
      { method: "POST", body: JSON.stringify({ nombre: "Meta Maria", montoObjetivo: 500 }) },
      tokenB
    );

    const resetA = await request(
      "/api/reiniciar",
      { method: "POST", body: JSON.stringify({ alcance: "todo" }) },
      tokenA
    );
    assert.equal(resetA.status, 200);

    const gestionA = await request("/api/gestion", {}, tokenA);
    assert.equal(gestionA.body.resumenGeneral.totalIngresos, 0);
    assert.equal(gestionA.body.resumenGeneral.totalGastadoEnConsumo, 0);

    const metasB = await request("/api/metas-ahorro", {}, tokenB);
    assert.equal(metasB.body.metas.length, 1);
    assert.equal(metasB.body.metas[0].nombre, "Meta Maria");
  });

  it("replica la hoja de Sueldo y Guardias de Notion y la conecta con el método 50/30/20", async () => {
    const mes = "2026-11";
    const rows = [
      { mes, guardia: "Guardia de fin de semana", fechaInicio: "2026-11-01", guardiasMonto: 15 },
      { mes, guardia: "Guardia nocturna", fechaInicio: "2026-11-02", fechaFin: "2026-11-06", guardiasMonto: 50 },
      { mes, guardia: "Guardia de fin de semana", fechaInicio: "2026-11-07", fechaFin: "2026-11-08", guardiasMonto: 30 },
      { mes, guardia: "Guardia nocturna", fechaInicio: "2026-11-16", fechaFin: "2026-11-20", guardiasMonto: 50 },
      { mes, guardia: "Guardia de fin de semana", fechaInicio: "2026-11-21", fechaFin: "2026-11-22", guardiasMonto: 30 },
      { mes, guardia: "Guardia completa", fechaInicio: "2026-11-27", guardiasMonto: 23 },
      { mes, guardia: "Guardia de fin de semana", fechaInicio: "2026-11-28", guardiasMonto: 10 },
      { mes, guardia: "Guardia nocturna", fechaInicio: "2026-11-30", guardiasMonto: 10 },
      { mes, guardia: "BONO", guardiasMonto: 50 },
      { mes, guardia: "SUELDO", guardiasMonto: 250, sueldo1: 147.5, sueldo2: 102.5 },
    ];

    for (const r of rows) {
      const res = await request("/api/sueldo", { method: "POST", body: JSON.stringify(r) }, tokenA);
      assert.equal(res.status, 201);
    }

    const sueldoNov = await request(`/api/sueldo?mes=${mes}`, {}, tokenA);
    assert.equal(sueldoNov.status, 200);
    assert.equal(sueldoNov.body.totales.sumaGuardias, 518);
    assert.equal(sueldoNov.body.totales.sumaSueldo1, 415.5);
    assert.equal(sueldoNov.body.totales.sumaSueldo2, 102.5);

    const firstId = sueldoNov.body.registros[0].id;
    const patched = await request(
      `/api/sueldo/${firstId}`,
      { method: "PATCH", body: JSON.stringify({ pagado: "PAGADO" }) },
      tokenA
    );
    assert.equal(patched.status, 200);
    assert.equal(patched.body.registro.pagado, "PAGADO");

    // Enviar Sueldo 1 (415.50) directamente al método 50/30/20
    const cobro = await request(
      "/api/sueldo/cobrar",
      { method: "POST", body: JSON.stringify({ mes, bloque: "sueldo1", autoApartar20: true }) },
      tokenA
    );
    assert.equal(cobro.status, 201);
    assert.equal(cobro.body.ingreso.monto, 415.5);
    assert.equal(cobro.body.planGuiado503020.division.necesidades.montoAsignado, 207.75);
    assert.equal(cobro.body.planGuiado503020.division.deseos.montoAsignado, 124.65);
    assert.equal(cobro.body.planGuiado503020.division.ahorro.montoAsignado, 83.1);

    // Crear fila vacía tipo "+ Nueva página" y editar todas sus columnas inline
    const blank = await request(
      "/api/sueldo",
      { method: "POST", body: JSON.stringify({ mes: "2026-12", guardia: "", guardiasMonto: 0 }) },
      tokenA
    );
    assert.equal(blank.status, 201);
    const blankId = blank.body.registro.id;

    const edited = await request(
      `/api/sueldo/${blankId}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          guardia: "Guardia completa",
          fechaInicio: "2026-12-05",
          fechaFin: "2026-12-06",
          guardiasMonto: 46,
          sueldo1: 23,
          sueldo2: 23,
          nombre: "Fin de semana doble",
          pagado: "PAGADO",
        }),
      },
      tokenA
    );
    assert.equal(edited.status, 200);
    assert.equal(edited.body.registro.guardia, "Guardia completa");
    assert.equal(edited.body.registro.sueldo2, 23);
    assert.equal(edited.body.registro.nombre, "Fin de semana doble");
  });
});
