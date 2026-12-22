import type { Metadata, Viewport } from "next";
import "@fontsource-variable/instrument-sans/wdth.css";
import "@fontsource/ibm-plex-mono/latin-400.css";
import first from "@/public/samples/default/first.json";
import "./globals.css";

const title = "altcuts", description = "A cutting room where every version of the edit stays alive. Press 1, 2 or 3 while the film plays, and the voice never stops.";
const home = process.env.NEXT_PUBLIC_SITE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "http://localhost:3000");

export const metadata: Metadata = {
  metadataBase: new URL(home),
  title, description, applicationName: title,
  openGraph: { type: "website", siteName: title, title: "altcuts: every version of the edit stays alive", description, url: "/" },
  twitter: { card: "summary_large_image", title: "altcuts: every version of the edit stays alive", description },
};
export const viewport: Viewport = { themeColor: "#09090b", colorScheme: "dark" };

/**
 * Runs before the app's own scripts. A new visitor gets the bundled film on its way at once.
 * Someone with a film of their own in this browser gets neither its bytes nor its poster.
 */
const START = `(function(){var own=0;try{own=localStorage.getItem("altcuts.session")}catch(e){}if(own)document.documentElement.dataset.own="1";var get=function(u){return fetch(u,{priority:"high"})};window.__early=own?{}:{"/samples/default/film.cut.gz":get("/samples/default/film.cut.gz"),"/samples/default/${first.take}":get("/samples/default/${first.take}")};for(var k in window.__early)window.__early[k].catch(function(){});var l=document.createElement("link");l.rel="preload";l.as="fetch";l.crossOrigin="anonymous";l.href="/sql-wasm.wasm";document.head.appendChild(l)})()`;

export default function Layout({ children }: { children: React.ReactNode }) {
  return <html lang="en" suppressHydrationWarning><head><script dangerouslySetInnerHTML={{ __html: START }} /></head><body>{children}</body></html>;
}
