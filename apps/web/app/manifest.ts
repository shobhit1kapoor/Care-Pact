import type { MetadataRoute } from "next";
export default function manifest(): MetadataRoute.Manifest {
  return { name: "CarePilot", short_name: "CarePilot", description: "Patient-scoped caregiver workspace", start_url: "/", display: "standalone", background_color: "#f5f9fd", theme_color: "#174e7a", icons: [] };
}
