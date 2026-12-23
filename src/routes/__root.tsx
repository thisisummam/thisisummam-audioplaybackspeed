import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import appCss from "../styles.css?url";
import { useEffect } from "react";

function ClickSound() {
  useEffect(() => {
    const audio = new Audio(`${import.meta.env.BASE_URL}click.mp3`);
    audio.preload = "auto";

    const handleClick = (event: MouseEvent) => {
      const target = event.target;
      if (!(target instanceof Element)) return;

      const button = target.closest(
        'button, [role="button"], input[type="button"], input[type="submit"], input[type="reset"]'
      );

      if (!button) return;
      if (button.matches(":disabled") || button.getAttribute("aria-disabled") === "true") return;

      const sound = audio.cloneNode(true) as HTMLAudioElement;
      sound.volume = audio.volume;
      sound.play().catch(() => {});
    };

    document.addEventListener("click", handleClick, true);
    return () => document.removeEventListener("click", handleClick, true);
  }, []);

  return null;
}

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { title: "thisisummam" },
      {
        name: "description",
        content:
          "Convert HTML animations into high-quality H.264 MP4 video in the browser. 60 FPS by default, up to 60 seconds.",
      },
      { name: "theme-color", content: "#000000" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/htmltomp4/favicon.svg" },
      { rel: "stylesheet", href: appCss },
    ],
  }),
  component: () => (
    <html lang="en" suppressHydrationWarning>
      <head>
        <HeadContent />
      </head>
      <body>
        <ClickSound />
        <Outlet />
        <Scripts />
      </body>
    </html>
  ),
});
