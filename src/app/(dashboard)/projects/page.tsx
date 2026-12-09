import { redirect } from "next/navigation";

/** Projects are channels in the sidebar now; the old list page goes home. */
export default function ProjectsPage() {
  redirect("/");
}
