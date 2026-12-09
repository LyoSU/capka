import { redirect } from "next/navigation";

/** Archived branches live in /branches now, behind its quiet "Архів" view. */
export default function ArchivedPage() {
  redirect("/branches?view=archive");
}
