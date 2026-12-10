import { api } from "./src/lib/api";

// Mock globalThis.window to satisfy isPreview/req logic
(globalThis as any).window = {
  localStorage: {
    getItem: (key: string) => (key === "auth.token" ? "TEST_TOKEN" : null),
  },
  location: {
    protocol: "http:",
    host: "localhost:8080",
  },
};

async function test() {
  try {
    const data = await api.referrals.overview(10);
    console.log("Success:", JSON.stringify(data).slice(0, 100));
  } catch (e: any) {
    console.error("Error status:", e.status);
    console.error("Error message:", e.message);
  }
}

test();
