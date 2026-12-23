import { createFileRoute } from "@tanstack/react-router";
import { ConverterApp } from "@/components/converter/ConverterApp";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return <ConverterApp />;
}
