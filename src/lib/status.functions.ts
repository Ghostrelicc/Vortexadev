import { createServerFn } from "@tanstack/react-start";
import { api } from "@/lib/api";

export const getStatus = createServerFn({ method: "GET" })
  .handler(async () => {
    return api.system.status();
  });
