import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// /admin, /kitchen and /reserve are page routes, not files. Without this, Vite sees "/admin",
// tries "/admin.jsx", and (on Windows, where names ignore case) serves Admin.jsx as raw code.
const pageRoutes = () => ({
  name: "page-routes",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const [path, query = ""] = (req.url || "").split("?");
      if (path === "/admin" || path === "/kitchen" || path === "/reserve") {
        req.url = "/" + (query ? "?" + query : "");
      }
      next();
    });
  },
});

export default defineConfig({
  plugins: [react(), pageRoutes()],
  server: {
    // "^/api/" (with the trailing slash) so that the file /api.js is NOT sent to the backend.
    proxy: { "^/api/": "http://localhost:3001" },
  },
});
