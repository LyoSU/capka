import { SettingsRoute, settingsMetadata, type SettingsRouteProps } from "@/components/settings/settings-route";

export const generateMetadata = settingsMetadata;

export default function SettingsPage(props: SettingsRouteProps) {
  return <SettingsRoute {...props} />;
}
