export const BUCKETS = {
  NECESIDADES: "necesidades",
  DESEOS: "deseos",
  AHORRO: "ahorro",
};

export const BUCKET_META = {
  necesidades: {
    nombre: "Necesidades (50%)",
    porcentaje: 50,
    factor: 0.5,
    descripcion: "Gastos esenciales para vivir y trabajar (pasaje, comida, vivienda, servicios, salud).",
  },
  deseos: {
    nombre: "Deseos y Estilo de Vida (30%)",
    porcentaje: 30,
    factor: 0.3,
    descripcion: "Gastos no esenciales o discrecionales (entretenimiento, salidas, compras, otros).",
  },
  ahorro: {
    nombre: "Ahorro a Futuro (20%)",
    porcentaje: 20,
    factor: 0.2,
    descripcion: "Dinero reservado para metas futuras, fondo de emergencia e inversión.",
  },
};

export const DEFAULT_CATEGORY_MAP = {
  // Necesidades (50%)
  pasaje: { tipo: BUCKETS.NECESIDADES, etiqueta: "Pasaje / Transporte" },
  comida: { tipo: BUCKETS.NECESIDADES, etiqueta: "Comida / Alimentación" },
  vivienda: { tipo: BUCKETS.NECESIDADES, etiqueta: "Vivienda / Alquiler" },
  servicios: { tipo: BUCKETS.NECESIDADES, etiqueta: "Servicios Básicos" },
  salud: { tipo: BUCKETS.NECESIDADES, etiqueta: "Salud / Farmacia" },
  educacion: { tipo: BUCKETS.NECESIDADES, etiqueta: "Educación" },

  // Deseos (30%)
  entretenimiento: { tipo: BUCKETS.DESEOS, etiqueta: "Entretenimiento" },
  salidas: { tipo: BUCKETS.DESEOS, etiqueta: "Salidas / Restaurantes" },
  compras: { tipo: BUCKETS.DESEOS, etiqueta: "Compras Personales" },
  suscripciones: { tipo: BUCKETS.DESEOS, etiqueta: "Suscripciones" },
  viajes: { tipo: BUCKETS.DESEOS, etiqueta: "Viajes" },
  otros: { tipo: BUCKETS.DESEOS, etiqueta: "Otros Gastos" },

  // Ahorro (20%)
  ahorro: { tipo: BUCKETS.AHORRO, etiqueta: "Ahorro General" },
  fondo_emergencia: { tipo: BUCKETS.AHORRO, etiqueta: "Fondo de Emergencia" },
  inversion: { tipo: BUCKETS.AHORRO, etiqueta: "Inversión a Futuro" },
};

const CATEGORY_ALIASES = {
  pasajes: "pasaje",
  transporte: "pasaje",
  bus: "pasaje",
  metro: "pasaje",
  taxi: "pasaje",
  uber: "pasaje",
  gasolina: "pasaje",
  movilidad: "pasaje",

  alimentos: "comida",
  alimentacion: "comida",
  supermercado: "comida",
  mercado: "comida",
  despensa: "comida",
  almuerzo: "comida",
  cena: "comida",
  desayuno: "comida",

  alquiler: "vivienda",
  renta: "vivienda",
  arriendo: "vivienda",
  hipoteca: "vivienda",

  luz: "servicios",
  agua: "servicios",
  internet: "servicios",
  telefono: "servicios",
  celular: "servicios",
  gas: "servicios",

  medicina: "salud",
  medico: "salud",
  farmacia: "salud",
  doctor: "salud",

  ocio: "entretenimiento",
  cine: "entretenimiento",
  juegos: "entretenimiento",
  videojuegos: "entretenimiento",
  streaming: "entretenimiento",
  fiesta: "entretenimiento",

  restaurante: "salidas",
  restaurantes: "salidas",
  cafe: "salidas",
  bar: "salidas",

  ropa: "compras",
  zapatos: "compras",
  tecnologia: "compras",

  otro: "otros",
  varios: "otros",
  miscelaneo: "otros",

  ahorros: "ahorro",
  emergencia: "fondo_emergencia",
  inversiones: "inversion",
};

export function normalizeCategoryKey(rawCategory) {
  if (!rawCategory || typeof rawCategory !== "string") {
    return "otros";
  }
  const cleaned = rawCategory
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, "_");

  if (!cleaned) {
    return "otros";
  }
  return CATEGORY_ALIASES[cleaned] || cleaned;
}

export function resolveCategoryInfo(rawCategory, customRules = {}, explicitTipo = null) {
  const categoria = normalizeCategoryKey(rawCategory);
  const validBuckets = Object.values(BUCKETS);

  let tipo = null;
  if (explicitTipo && validBuckets.includes(explicitTipo)) {
    tipo = explicitTipo;
  } else if (customRules[categoria] && validBuckets.includes(customRules[categoria])) {
    tipo = customRules[categoria];
  } else if (DEFAULT_CATEGORY_MAP[categoria]) {
    tipo = DEFAULT_CATEGORY_MAP[categoria].tipo;
  } else {
    tipo = BUCKETS.DESEOS;
  }

  const etiqueta = DEFAULT_CATEGORY_MAP[categoria]?.etiqueta || formatLabel(categoria);
  return { categoria, tipo, etiqueta };
}

function formatLabel(slug) {
  return slug
    .split("_")
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");
}
