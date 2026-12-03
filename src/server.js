import { createApp } from "./app.js";

const PORT = Number(process.env.PORT) || 3000;
const app = createApp();

app.listen(PORT, () => {
  console.log(`API de Finanzas 50/30/20 ejecutándose en http://localhost:${PORT}`);
});
