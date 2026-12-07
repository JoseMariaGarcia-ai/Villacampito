export const ENV = {
  /** MySQL connection string, e.g. mysql://user:pass@host:3306/dbname */
  databaseUrl: process.env.DATABASE_URL ?? "",
  isProduction: process.env.NODE_ENV === "production",
  // La contraseña del panel /admin se lee en server/_core/adminAuth.ts
  // (variable ADMIN_PASSWORD, sin valor por defecto: el repositorio es público).
};
