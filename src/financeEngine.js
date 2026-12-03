import { BUCKETS, BUCKET_META, resolveCategoryInfo } from "./categories.js";
import { DEFAULT_CONFIG } from "./storage.js";

export function round2(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function resolveMonthRange(mes) {
  if (!mes) return {};
  const [yearStr, monthStr] = String(mes).split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const lastDay = new Date(year, month, 0).getDate();
  return {
    desde: `${yearStr}-${monthStr}-01`,
    hasta: `${yearStr}-${monthStr}-${String(lastDay).padStart(2, "0")}`,
  };
}

function filterByDateRange(items, { desde, hasta, mes } = {}) {
  const monthRange = mes ? resolveMonthRange(mes) : {};
  const effDesde = desde || monthRange.desde;
  const effHasta = hasta || monthRange.hasta;

  return items.filter((item) => {
    const fecha = String(item.fecha || "").slice(0, 10);
    if (effDesde && fecha < effDesde) return false;
    if (effHasta && fecha > effHasta) return false;
    return true;
  });
}

function buildCategoryBreakdown(gastos, customRules = {}) {
  const map = new Map();
  let totalGastosOperativos = 0;
  let totalMovimientosAhorro = 0;

  for (const gasto of gastos) {
    const { categoria, tipo, etiqueta } = resolveCategoryInfo(
      gasto.categoria,
      customRules,
      gasto.tipo
    );
    const monto = Number(gasto.monto) || 0;

    if (tipo === BUCKETS.AHORRO) {
      totalMovimientosAhorro = round2(totalMovimientosAhorro + monto);
    } else {
      totalGastosOperativos = round2(totalGastosOperativos + monto);
    }

    const existing = map.get(categoria) || {
      categoria,
      etiqueta,
      tipo,
      totalGastado: 0,
      cantidadMovimientos: 0,
    };
    existing.totalGastado = round2(existing.totalGastado + monto);
    existing.cantidadMovimientos += 1;
    map.set(categoria, existing);
  }

  const totalGeneral = round2(totalGastosOperativos + totalMovimientosAhorro);

  const todas = Array.from(map.values())
    .map((item) => ({
      ...item,
      promedioPorMovimiento: round2(item.totalGastado / item.cantidadMovimientos),
      porcentajeDelGastoTotal:
        totalGeneral > 0 ? round2((item.totalGastado / totalGeneral) * 100) : 0,
    }))
    .sort((a, b) => b.totalGastado - a.totalGastado);

  return {
    todas,
    soloConsumo: todas.filter((c) => c.tipo !== BUCKETS.AHORRO),
    totalGastosOperativos,
    totalMovimientosAhorro,
    totalGeneral,
  };
}

function allocateBucketByHistory(
  budgetAmount,
  bucketType,
  categoryBreakdown,
  customRules = {},
  prioridadesGasto = []
) {
  const defaultsByBucket = {
    [BUCKETS.NECESIDADES]: [
      { categoria: "comida", peso: 0.5 },
      { categoria: "pasaje", peso: 0.25 },
      { categoria: "servicios", peso: 0.25 },
    ],
    [BUCKETS.DESEOS]: [
      { categoria: "entretenimiento", peso: 0.5 },
      { categoria: "salidas", peso: 0.25 },
      { categoria: "otros", peso: 0.25 },
    ],
  };

  const historicalItems = categoryBreakdown.filter((c) => c.tipo === bucketType);
  const historicalTotal = historicalItems.reduce((acc, c) => acc + c.totalGastado, 0);
  const histMap = new Map(historicalItems.map((c) => [c.categoria, c.totalGastado]));

  const userPriorities = (prioridadesGasto || [])
    .map((p) => {
      const info = resolveCategoryInfo(p.categoria, customRules, p.tipo);
      return {
        categoria: info.categoria,
        etiqueta: info.etiqueta,
        tipo: info.tipo,
        pesoRaw: Number(p.peso) || 0,
      };
    })
    .filter((p) => p.tipo === bucketType && p.pesoRaw > 0);
  const userTotal = userPriorities.reduce((acc, p) => acc + p.pesoRaw, 0);

  let source = "historial_real";
  let weights = [];

  if (userTotal > 0) {
    source = "prioridad_usuario";
    weights = userPriorities
      .map((p) => ({
        categoria: p.categoria,
        etiqueta: p.etiqueta,
        gastoHistorico: histMap.get(p.categoria) || 0,
        peso: p.pesoRaw / userTotal,
      }))
      .sort((a, b) => b.peso - a.peso);
  } else if (historicalTotal > 0) {
    weights = historicalItems.map((c) => ({
      categoria: c.categoria,
      etiqueta: c.etiqueta,
      gastoHistorico: c.totalGastado,
      peso: c.totalGastado / historicalTotal,
    }));
  } else {
    source = "referencia_inicial";
    weights = (defaultsByBucket[bucketType] || []).map((d) => {
      const info = resolveCategoryInfo(d.categoria, customRules, bucketType);
      return {
        categoria: info.categoria,
        etiqueta: info.etiqueta,
        gastoHistorico: 0,
        peso: d.peso,
      };
    });
  }

  let remaining = round2(budgetAmount);
  const asignacionPorCategoria = weights.map((w, idx) => {
    const isLast = idx === weights.length - 1;
    const montoAsignado = isLast ? round2(remaining) : round2(budgetAmount * w.peso);
    remaining = round2(remaining - montoAsignado);
    return {
      categoria: w.categoria,
      etiqueta: w.etiqueta,
      porcentajeDentroDelBloque: round2(w.peso * 100),
      montoAsignado,
      gastoHistoricoReferencia: round2(w.gastoHistorico),
    };
  });

  return {
    fuentePesos: source,
    asignacionPorCategoria,
  };
}

export function allocateSavingsToGoals(savingsAmount, metasAhorro = []) {
  const metasPendientes = metasAhorro
    .map((m) => ({
      ...m,
      faltante: Math.max(0, round2((m.montoObjetivo || 0) - (m.montoActual || 0))),
    }))
    .filter((m) => m.faltante > 0);

  if (metasPendientes.length === 0) {
    return {
      fondoEmergenciaYAhorroLibre: round2(savingsAmount),
      distribucionMetas: [],
    };
  }

  const totalFaltante = metasPendientes.reduce((acc, m) => acc + m.faltante, 0);
  let remainingToDistribute = round2(savingsAmount);
  const distribucionMetas = [];

  for (const meta of metasPendientes) {
    if (remainingToDistribute <= 0) break;
    const share = round2((meta.faltante / totalFaltante) * savingsAmount);
    const asignado = Math.min(remainingToDistribute, meta.faltante, Math.max(share, 0));
    if (asignado > 0) {
      distribucionMetas.push({
        metaId: meta.id,
        nombre: meta.nombre,
        faltanteActual: meta.faltante,
        montoSugerido: round2(asignado),
      });
      remainingToDistribute = round2(remainingToDistribute - asignado);
    }
  }

  return {
    fondoEmergenciaYAhorroLibre: round2(remainingToDistribute),
    distribucionMetas,
  };
}

function computeRecurringSummary(gastosRecurrentes = [], customRules = {}) {
  const activos = gastosRecurrentes.filter((r) => r.activo !== false);
  const factorMensual = {
    diario: 30,
    semanal: 4,
    quincenal: 2,
    mensual: 1,
  };

  let totalMensualNecesidades = 0;
  let totalMensualDeseos = 0;

  const detalle = activos.map((rec) => {
    const resolved = resolveCategoryInfo(rec.categoria, customRules, rec.tipo);
    const mult = factorMensual[rec.frecuencia] || 1;
    const equivalenteMensual = round2((Number(rec.monto) || 0) * mult);

    if (resolved.tipo === BUCKETS.NECESIDADES) {
      totalMensualNecesidades = round2(totalMensualNecesidades + equivalenteMensual);
    } else if (resolved.tipo === BUCKETS.DESEOS) {
      totalMensualDeseos = round2(totalMensualDeseos + equivalenteMensual);
    }

    return {
      ...rec,
      categoria: resolved.categoria,
      etiqueta: resolved.etiqueta,
      tipo: resolved.tipo,
      equivalenteMensual,
    };
  });

  return {
    cantidadActivos: detalle.length,
    compromisoMensualTotal: round2(totalMensualNecesidades + totalMensualDeseos),
    compromisoMensualNecesidades: totalMensualNecesidades,
    compromisoMensualDeseos: totalMensualDeseos,
    detalle,
  };
}

function analyzeAntExpenses(gastos, customRules = {}, threshold = 15) {
  const excludedCategories = new Set(["vivienda", "servicios", "educacion", "salud", "ahorro", "fondo_emergencia", "inversion"]);
  const smallExpenses = gastos.filter((g) => {
    const resolved = resolveCategoryInfo(g.categoria, customRules, g.tipo);
    return (
      resolved.tipo !== BUCKETS.AHORRO &&
      !excludedCategories.has(resolved.categoria) &&
      Number(g.monto) > 0 &&
      Number(g.monto) <= threshold
    );
  });

  const byCat = new Map();
  let totalHormiga = 0;
  for (const g of smallExpenses) {
    const resolved = resolveCategoryInfo(g.categoria, customRules, g.tipo);
    const monto = Number(g.monto) || 0;
    totalHormiga = round2(totalHormiga + monto);
    const cur = byCat.get(resolved.categoria) || {
      categoria: resolved.categoria,
      etiqueta: resolved.etiqueta,
      cantidad: 0,
      total: 0,
    };
    cur.cantidad += 1;
    cur.total = round2(cur.total + monto);
    byCat.set(resolved.categoria, cur);
  }

  const patronesFrecuentes = Array.from(byCat.values())
    .filter((c) => c.cantidad >= 2)
    .sort((a, b) => b.total - a.total);

  return {
    umbralMonto: threshold,
    cantidadMovimientos: smallExpenses.length,
    totalGastosHormiga: totalHormiga,
    ahorroPotencialSiReduces50PorCiento: round2(totalHormiga * 0.5),
    ahorroPotencialAnualProyectado: round2(totalHormiga * 0.5 * 12),
    patronesFrecuentes,
  };
}

function buildDailyAntiSpendControl(totalIngresos, gastadoPorBloque, gastosFiltrados, now = new Date()) {
  const presupuestoNecesidades = round2(totalIngresos * BUCKET_META.necesidades.factor);
  const presupuestoDeseos = round2(totalIngresos * BUCKET_META.deseos.factor);
  const disponibleNecesidades = round2(presupuestoNecesidades - gastadoPorBloque.necesidades);
  const disponibleDeseos = round2(presupuestoDeseos - gastadoPorBloque.deseos);
  const disponibleConsumoTotal = round2(
    Math.max(0, disponibleNecesidades) + Math.max(0, disponibleDeseos)
  );

  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const dayOfMonth = now.getUTCDate();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const diasRestantesMes = Math.max(1, daysInMonth - dayOfMonth + 1);

  const diasConGasto = new Set(
    gastosFiltrados.map((g) => String(g.fecha || "").slice(0, 10)).filter(Boolean)
  ).size;
  const totalConsumo = round2(gastadoPorBloque.necesidades + gastadoPorBloque.deseos);
  const gastoPromedioPorDiaActivo =
    diasConGasto > 0 ? round2(totalConsumo / diasConGasto) : 0;

  const maximoDiarioConsumo =
    totalIngresos > 0 ? round2(disponibleConsumoTotal / diasRestantesMes) : 0;
  const maximoDiarioDeseos =
    totalIngresos > 0 ? round2(Math.max(0, disponibleDeseos) / diasRestantesMes) : 0;

  return {
    diasRestantesMes,
    disponibleTotalSinTocarAhorro: disponibleConsumoTotal,
    maximoDiarioRecomendado: maximoDiarioConsumo,
    maximoDiarioSoloDeseos: maximoDiarioDeseos,
    gastoPromedioPorDiaActivo,
    alertaRitmo:
      totalIngresos > 0 && gastoPromedioPorDiaActivo > maximoDiarioConsumo && maximoDiarioConsumo >= 0
        ? "ritmo_alto"
        : "ritmo_controlado",
  };
}

export function buildMonthlyTrend(state) {
  const monthsMap = new Map();

  const ensureMonth = (ym) => {
    if (!monthsMap.has(ym)) {
      monthsMap.set(ym, {
        mes: ym,
        ingresos: 0,
        gastosConsumo: 0,
        ahorroDirecto: 0,
        balance: 0,
      });
    }
    return monthsMap.get(ym);
  };

  for (const ing of state.ingresos) {
    const ym = String(ing.fecha || "").slice(0, 7);
    if (!ym) continue;
    const entry = ensureMonth(ym);
    entry.ingresos = round2(entry.ingresos + (Number(ing.monto) || 0));
  }

  for (const g of state.gastos) {
    const ym = String(g.fecha || "").slice(0, 7);
    if (!ym) continue;
    const entry = ensureMonth(ym);
    const resolved = resolveCategoryInfo(g.categoria, state.categoriaReglas, g.tipo);
    const monto = Number(g.monto) || 0;
    if (resolved.tipo === BUCKETS.AHORRO) {
      entry.ahorroDirecto = round2(entry.ahorroDirecto + monto);
    } else {
      entry.gastosConsumo = round2(entry.gastosConsumo + monto);
    }
  }

  return Array.from(monthsMap.values())
    .map((m) => ({
      ...m,
      balance: round2(m.ingresos - m.gastosConsumo - m.ahorroDirecto),
    }))
    .sort((a, b) => b.mes.localeCompare(a.mes));
}

export function calculate503020Plan(montoInput, state, options = {}) {
  const monto = round2(montoInput);
  const frecuencia = options.frecuencia || "mensual"; // mensual | quincenal | semanal

  const necesidadesTotal = round2(monto * BUCKET_META.necesidades.factor);
  const deseosTotal = round2(monto * BUCKET_META.deseos.factor);
  const ahorroTotal = round2(monto - necesidadesTotal - deseosTotal);

  const breakdown = buildCategoryBreakdown(state.gastos, state.categoriaReglas);

  const necesidadesPlan = allocateBucketByHistory(
    necesidadesTotal,
    BUCKETS.NECESIDADES,
    breakdown.todas,
    state.categoriaReglas,
    state.prioridadesGasto
  );
  const deseosPlan = allocateBucketByHistory(
    deseosTotal,
    BUCKETS.DESEOS,
    breakdown.todas,
    state.categoriaReglas,
    state.prioridadesGasto
  );
  const ahorroPlan = allocateSavingsToGoals(ahorroTotal, state.metasAhorro);

  const totalNecesidadesHist = breakdown.todas
    .filter((c) => c.tipo === BUCKETS.NECESIDADES)
    .reduce((acc, c) => acc + c.totalGastado, 0);
  const totalDeseosHist = breakdown.todas
    .filter((c) => c.tipo === BUCKETS.DESEOS)
    .reduce((acc, c) => acc + c.totalGastado, 0);

  const recurrentes = computeRecurringSummary(state.gastosRecurrentes, state.categoriaReglas);
  const consejos = [];

  if (necesidadesPlan.fuentePesos === "prioridad_usuario" || deseosPlan.fuentePesos === "prioridad_usuario") {
    consejos.push(
      "El reparto 50/30/20 está usando las prioridades de mayor gasto que tú definiste manualmente."
    );
  } else if (breakdown.soloConsumo.length > 0) {
    const mayor = breakdown.soloConsumo[0];
    consejos.push(
      `Tu categoría de mayor gasto histórico es "${mayor.etiqueta}" (${mayor.porcentajeDelGastoTotal}% de tus movimientos). El reparto sugerido prioriza cubrir ese patrón sin romper el límite 50/30/20.`
    );
  } else {
    consejos.push(
      "Aún no tienes gastos registrados; se usó una distribución base (comida, pasaje, servicios y entretenimiento). A medida que registres gastos, el reparto se ajustará a lo que más gastas."
    );
  }

  if (totalNecesidadesHist > necesidadesTotal && totalNecesidadesHist > 0) {
    consejos.push(
      `Atención: tu historial en Necesidades (${round2(totalNecesidadesHist)}) supera el 50% de este pago (${necesidadesTotal}). Revisa rubros como comida o pasaje para no afectar tu ahorro.`
    );
  }
  if (totalDeseosHist > deseosTotal && totalDeseosHist > 0) {
    consejos.push(
      `Atención: tu historial en Deseos (${round2(totalDeseosHist)}) supera el tope del 30% (${deseosTotal}). Limita gastos en entretenimiento u otros para cumplir tu meta.`
    );
  }
  if (recurrentes.compromisoMensualNecesidades > necesidadesTotal && frecuencia === "mensual") {
    consejos.push(
      `Tus gastos fijos/recurrentes en Necesidades (${recurrentes.compromisoMensualNecesidades}) exceden el 50% de este pago (${necesidadesTotal}).`
    );
  }

  const periodosPorMes = frecuencia === "semanal" ? 4 : frecuencia === "quincenal" ? 2 : 1;
  const ahorroMensualEstimado = round2(ahorroTotal * periodosPorMes);

  return {
    moneda: state.configuracion?.moneda || DEFAULT_CONFIG.moneda,
    simboloMoneda: state.configuracion?.simboloMoneda || DEFAULT_CONFIG.simboloMoneda,
    montoBase: monto,
    frecuenciaPago: frecuencia,
    metodo: "50/30/20",
    division: {
      necesidades: {
        ...BUCKET_META.necesidades,
        montoAsignado: necesidadesTotal,
        ...necesidadesPlan,
      },
      deseos: {
        ...BUCKET_META.deseos,
        montoAsignado: deseosTotal,
        ...deseosPlan,
      },
      ahorro: {
        ...BUCKET_META.ahorro,
        montoAsignado: ahorroTotal,
        ...ahorroPlan,
      },
    },
    ahorroFuturoProyeccion: {
      ahorroPorEstePago: ahorroTotal,
      ahorroMensualEstimado,
      en3Meses: round2(ahorroMensualEstimado * 3),
      en6Meses: round2(ahorroMensualEstimado * 6),
      en12Meses: round2(ahorroMensualEstimado * 12),
    },
    enQueGastasMas: breakdown.soloConsumo.slice(0, 5),
    consejos,
  };
}

export function buildExpenseManagementSummary(state, filters = {}) {
  const ingresosFiltrados = filterByDateRange(state.ingresos, filters);
  const gastosFiltrados = filterByDateRange(state.gastos, filters);

  const totalIngresos = round2(
    ingresosFiltrados.reduce((acc, ing) => acc + (Number(ing.monto) || 0), 0)
  );
  const breakdown = buildCategoryBreakdown(gastosFiltrados, state.categoriaReglas);

  const presupuestoNecesidades = round2(totalIngresos * BUCKET_META.necesidades.factor);
  const presupuestoDeseos = round2(totalIngresos * BUCKET_META.deseos.factor);
  const presupuestoAhorro = round2(
    totalIngresos - presupuestoNecesidades - presupuestoDeseos
  );

  const gastadoPorBloque = {
    necesidades: 0,
    deseos: 0,
    ahorro: 0,
  };

  for (const cat of breakdown.todas) {
    gastadoPorBloque[cat.tipo] = round2(
      (gastadoPorBloque[cat.tipo] || 0) + cat.totalGastado
    );
  }

  const saldoDisponible = round2(totalIngresos - breakdown.totalGastosOperativos);
  const dineroAhorradoEnMetas = round2(
    state.metasAhorro.reduce((acc, m) => acc + (Number(m.montoActual) || 0), 0)
  );
  const ahorroEfectivo = round2(gastadoPorBloque.ahorro + dineroAhorradoEnMetas);

  const evaluarEstado = (gastado, presupuesto, esAhorro = false) => {
    if (presupuesto <= 0) {
      return gastado > 0 ? (esAhorro ? "ahorrando_sin_ingreso" : "sin_presupuesto") : "sin_datos";
    }
    const ratio = (gastado / presupuesto) * 100;
    if (esAhorro) {
      if (ratio >= 100) return "meta_cumplida";
      if (ratio >= 50) return "en_progreso";
      return "bajo";
    }
    if (ratio > 100) return "excedido";
    if (ratio >= 85) return "en_alerta";
    return "saludable";
  };

  const pct = (part, total) => (total > 0 ? round2((part / total) * 100) : 0);

  const estadoMetodo503020 = {
    necesidades: {
      nombre: BUCKET_META.necesidades.nombre,
      objetivoPorcentaje: 50,
      presupuestoIdeal: presupuestoNecesidades,
      gastadoReal: gastadoPorBloque.necesidades,
      disponible: round2(presupuestoNecesidades - gastadoPorBloque.necesidades),
      porcentajeDelIngresoGastado: pct(gastadoPorBloque.necesidades, totalIngresos),
      porcentajeUsadoDelBloque: pct(gastadoPorBloque.necesidades, presupuestoNecesidades),
      estado: evaluarEstado(gastadoPorBloque.necesidades, presupuestoNecesidades, false),
    },
    deseos: {
      nombre: BUCKET_META.deseos.nombre,
      objetivoPorcentaje: 30,
      presupuestoIdeal: presupuestoDeseos,
      gastadoReal: gastadoPorBloque.deseos,
      disponible: round2(presupuestoDeseos - gastadoPorBloque.deseos),
      porcentajeDelIngresoGastado: pct(gastadoPorBloque.deseos, totalIngresos),
      porcentajeUsadoDelBloque: pct(gastadoPorBloque.deseos, presupuestoDeseos),
      estado: evaluarEstado(gastadoPorBloque.deseos, presupuestoDeseos, false),
    },
    ahorro: {
      nombre: BUCKET_META.ahorro.nombre,
      objetivoPorcentaje: 20,
      metaIdeal: presupuestoAhorro,
      ahorradoRegistrado: ahorroEfectivo,
      faltanteParaMeta20: Math.max(0, round2(presupuestoAhorro - ahorroEfectivo)),
      porcentajeDelIngresoAhorrado: pct(ahorroEfectivo, totalIngresos),
      cumplimientoPorcentaje: pct(ahorroEfectivo, presupuestoAhorro),
      estado: evaluarEstado(ahorroEfectivo, presupuestoAhorro, true),
    },
  };

  // Presupuesto detallado por categoría usando las proporciones reales del historial
  const spentMap = new Map(breakdown.todas.map((c) => [c.categoria, c]));
  const necAlloc = allocateBucketByHistory(
    presupuestoNecesidades,
    BUCKETS.NECESIDADES,
    breakdown.todas,
    state.categoriaReglas,
    state.prioridadesGasto
  );
  const desAlloc = allocateBucketByHistory(
    presupuestoDeseos,
    BUCKETS.DESEOS,
    breakdown.todas,
    state.categoriaReglas,
    state.prioridadesGasto
  );

  const presupuestoPorCategoria = [
    ...necAlloc.asignacionPorCategoria.map((a) => ({ ...a, tipo: BUCKETS.NECESIDADES })),
    ...desAlloc.asignacionPorCategoria.map((a) => ({ ...a, tipo: BUCKETS.DESEOS })),
  ].map((item) => {
    const spent = spentMap.get(item.categoria)?.totalGastado || 0;
    const restante = round2(item.montoAsignado - spent);
    return {
      categoria: item.categoria,
      etiqueta: item.etiqueta,
      tipo: item.tipo,
      presupuestoSugerido: item.montoAsignado,
      gastado: spent,
      restante,
      porcentajeUsado: pct(spent, item.montoAsignado),
      estado: evaluarEstado(spent, item.montoAsignado, false),
    };
  });

  const controlAntiGastoDiario = buildDailyAntiSpendControl(
    totalIngresos,
    gastadoPorBloque,
    gastosFiltrados
  );
  const umbralHormiga =
    Number(state.configuracion?.umbralGastoHormiga) || DEFAULT_CONFIG.umbralGastoHormiga;
  const analisisGastosHormiga = analyzeAntExpenses(
    gastosFiltrados,
    state.categoriaReglas,
    umbralHormiga
  );
  const compromisosRecurrentes = computeRecurringSummary(
    state.gastosRecurrentes,
    state.categoriaReglas
  );

  const recomendaciones = [];
  if (totalIngresos === 0) {
    recomendaciones.push(
      "Registra tu primer pago en POST /api/ingresos para activar el presupuesto automático 50/30/20."
    );
  }
  if (necAlloc.fuentePesos === "prioridad_usuario" || desAlloc.fuentePesos === "prioridad_usuario") {
    recomendaciones.push(
      "Los límites por categoría están guiados por tus prioridades manuales de en qué gastas más."
    );
  }
  if (breakdown.soloConsumo.length > 0) {
    const top = breakdown.soloConsumo[0];
    recomendaciones.push(
      `En lo que más gastas es "${top.etiqueta}": ${top.totalGastado} (${top.porcentajeDelGastoTotal}% de tus gastos en ${top.cantidadMovimientos} movimiento(s)).`
    );
  }
  if (estadoMetodo503020.necesidades.estado === "excedido") {
    recomendaciones.push(
      `Tus Necesidades superaron el 50% recomendado por ${round2(Math.abs(estadoMetodo503020.necesidades.disponible))}. Revisa tus gastos de comida o pasaje.`
    );
  }
  if (estadoMetodo503020.deseos.estado === "excedido") {
    recomendaciones.push(
      `Tus Deseos superaron el 30% recomendado por ${round2(Math.abs(estadoMetodo503020.deseos.disponible))}. Reduce entretenimiento o salidas para proteger tu ahorro.`
    );
  }
  if (totalIngresos > 0 && controlAntiGastoDiario.alertaRitmo === "ritmo_alto") {
    recomendaciones.push(
      `Tu ritmo de gasto diario (${controlAntiGastoDiario.gastoPromedioPorDiaActivo}) supera tu máximo diario recomendado (${controlAntiGastoDiario.maximoDiarioRecomendado}) para cerrar el mes sin tocar el 20% de ahorro.`
    );
  }
  if (analisisGastosHormiga.patronesFrecuentes.length > 0) {
    const topHormiga = analisisGastosHormiga.patronesFrecuentes[0];
    recomendaciones.push(
      `Gastos hormiga detectados en "${topHormiga.etiqueta}" (${topHormiga.cantidad} compras pequeñas = ${topHormiga.total}). Reduciéndolos a la mitad ahorrarías ${analisisGastosHormiga.ahorroPotencialSiReduces50PorCiento} este período.`
    );
  }
  if (totalIngresos > 0 && estadoMetodo503020.ahorro.faltanteParaMeta20 > 0) {
    recomendaciones.push(
      `Para cumplir el 20% de ahorro a futuro te falta apartar ${estadoMetodo503020.ahorro.faltanteParaMeta20}.`
    );
  }

  return {
    configuracion: state.configuracion || DEFAULT_CONFIG,
    periodo: {
      mes: filters.mes || null,
      desde: filters.desde || null,
      hasta: filters.hasta || null,
    },
    resumenGeneral: {
      totalIngresos,
      totalGastadoEnConsumo: breakdown.totalGastosOperativos,
      totalMovimientosAhorroDirecto: breakdown.totalMovimientosAhorro,
      totalAhorradoEnMetas: dineroAhorradoEnMetas,
      saldoDisponibleSinContarMetas: saldoDisponible,
      saldoNetoDespuesDeAhorroEnMetas: round2(saldoDisponible - dineroAhorradoEnMetas),
      cantidadIngresos: ingresosFiltrados.length,
      cantidadGastos: gastosFiltrados.length,
    },
    comoGestionoMisGastos: {
      categoriaMayorGasto: breakdown.soloConsumo[0] || null,
      rankingPorCategoria: breakdown.todas,
      presupuestoPorCategoria,
      prioridadesUsuario: state.prioridadesGasto || [],
    },
    estadoMetodo503020,
    controlAntiGastoDiario,
    analisisGastosHormiga,
    compromisosRecurrentes,
    metasAhorro: state.metasAhorro.map((m) => ({
      ...m,
      progresoPorcentaje:
        m.montoObjetivo > 0
          ? Math.min(100, round2((m.montoActual / m.montoObjetivo) * 100))
          : 0,
      faltante: Math.max(0, round2((m.montoObjetivo || 0) - (m.montoActual || 0))),
    })),
    recomendaciones,
  };
}
