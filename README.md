# Finanzas 50/30/20 — API Multiusuario y App Android (APK)

Sistema personalizable para administrar gastos diarios (`pasaje`, `comida`, `entretenimiento`, `otros`), definir manualmente en qué gastas más, calcular el método **50/30/20** al recibir un pago y construir ahorros a futuro, con **cuentas individuales por usuario** y **aplicación Android (`.apk`) con notificaciones y actualización remota desde GitHub**.

---

## 1. API Multiusuario (Node.js + Express)

### Inicio rápido
```bash
npm install
npm start
```
Panel web disponible en `http://localhost:3000`.

### Autenticación y cuentas aisladas
Cada usuario crea su propia cuenta y sus pagos, gastos, metas y prioridades se guardan aislados en `data/accounts/<userId>.json`:
- `POST /api/auth/registro` (`{ nombre, email, password }`)
- `POST /api/auth/login` (`{ email, password }`)
- `GET / PATCH /api/auth/perfil`

Todas las rutas financieras requieren cabecera `Authorization: Bearer <token>`:
- `GET /api/gestion` (y `/api/resumen`): ranking de en qué gastas más, límites por categoría, control diario anti-gasto, detector de gastos hormiga y metas.
- `GET / PUT / DELETE /api/prioridades-gasto`: definir manualmente en qué gastas más (`comida`, `pasaje`, etc.).
- `POST /api/ingresos` y `POST /api/metodo-50-30-20/calcular`: dividir pagos en 50/30/20 guiado por tus prioridades/historial, con opción `autoApartar20: true`.
- `GET / POST / PATCH / DELETE /api/gastos`
- `GET / POST / DELETE /api/gastos-recurrentes` y `POST /api/gastos-recurrentes/:id/registrar`
- `GET / POST / PATCH / DELETE /api/metas-ahorro` y `POST /api/metas-ahorro/:id/aportar`
- `GET / POST / PATCH / DELETE /api/sueldo` y `POST /api/sueldo/cobrar`: control mensual de Sueldo y Guardias (tipo Notion: `Guardia de fin de semana`, `Guardia nocturna`, `Guardia completa`, `Horas extras`, `Actividad especial`, `BONO`, `SUELDO`, `CESTA TICKET`, `SUELDO 1`, `SUELDO 2`, `PAGADO` y Vista de Calendario) conectado directo al método 50/30/20.
- `POST /api/reiniciar` (`{ alcance: "ingresos" | "todo" }`)
- `GET /api/exportar?formato=csv|json`

---

## 2. Aplicación Android (`.apk`) y Actualización Remota desde GitHub

El proyecto Android nativo vive en `android-app/` (`com.gabriel.finanzas503020`):
- **Funciona en dos modos**:
  - **Modo Local en el teléfono**: cuentas y cálculo 50/30/20 funcionando al instante sin servidor externo.
  - **Modo Vinculado a Servidor API**: en la pantalla de inicio puedes ingresar la URL de tu servidor Node.js (ej. `http://TU_IP:3000` o tu dominio HTTPS).
- **Notificaciones y actualización remota sin desinstalar**:
  - Verifica automáticamente cada 6 horas (`WorkManager`) y al abrir la app los **Releases de GitHub** (`releases/latest`).
  - Cuando publicas una nueva versión (`v1.0.1`, `v1.0.2`, etc.), la app muestra una notificación en el teléfono y un botón **Actualizar ahora**.
  - Al tocarlo, descarga el nuevo `.apk` firmado con la **misma firma digital** y lo instala encima de la versión anterior conservando todos tus datos (solo requiere autorizar una vez "Instalar apps desconocidas" en Android).

### Cómo publicar una nueva actualización de la APK
El workflow [.github/workflows/android-release.yml](.github/workflows/android-release.yml) compila, firma y publica automáticamente el APK en GitHub Releases cuando subes un tag:

```bash
git tag v1.0.1
git push origin v1.0.1
```

## Pruebas automáticas

```bash
npm test
```
