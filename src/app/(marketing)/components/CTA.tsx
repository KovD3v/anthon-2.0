import { ArrowRight } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Reveal } from "@/components/ui/reveal";

export function CTA() {
  return (
    <section className="bg-brand-yellow py-16 text-[#171714] md:py-24">
      <div className="container mx-auto px-4 md:px-6 text-center">
        <Reveal variant="scale">
          <h2 className="font-display mx-auto mb-6 max-w-4xl text-4xl font-bold uppercase leading-none tracking-tight sm:text-5xl">
            Prepara la testa per la prossima gara
          </h2>
          <p className="mx-auto mb-8 max-w-2xl text-xl text-[#171714]/75">
            Racconta ad Anthon cosa stai affrontando. La prima routine parte da
            lì.
          </p>
          <div className="flex flex-col gap-4 sm:flex-row sm:justify-center">
            <Button
              size="lg"
              className="gap-2 bg-[#171714] font-bold text-[#f8f5eb] hover:bg-[#252520]"
              asChild
            >
              <Link href="/chat">
                Inizia in chat <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
            <Button
              size="lg"
              variant="ghost"
              className="border border-[#171714] bg-[#f8f5eb] font-semibold text-[#171714] hover:bg-white hover:text-[#171714]"
              asChild
            >
              <Link href="/pricing">Confronta i piani</Link>
            </Button>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
