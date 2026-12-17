# AVISO DE SEGURIDAD Y OBSOLESCENCIA (`CFG-003`)

Esta carpeta corresponde a una arquitectura heredada que **NO se despliega ni se utiliza en producción**.
El backend productivo único y auditado de SADI es `sadi-core-api/` (PostgreSQL 17 nativo en VPS) y el frontend productivo es `_react_legacy/SADI_React-Node.js/` (Vercel).

- **Política:** No exponer esta ruta en Nginx, Apache ni Vercel.
- **Mantenimiento:** Toda corrección funcional o de seguridad se aplica exclusivamente sobre `sadi-core-api/` y `_react_legacy/SADI_React-Node.js/`.
