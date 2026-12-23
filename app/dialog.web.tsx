import { Redirect } from "expo-router";

// A browser draws its questions over the page (components/app/dialog-host.web.tsx).
export default function DialogRoute() {
  return <Redirect href="/" />;
}
