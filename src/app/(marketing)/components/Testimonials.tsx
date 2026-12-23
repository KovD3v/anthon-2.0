import { ClipboardCheck, Repeat2, Route } from "lucide-react";
import { Reveal } from "@/components/ui/reveal";

const method = [
  {
    id: "method-context",
    label: "Contesto",
    title: "Parte dalla situazione reale",
    description:
      "Anthon considera lo sport che pratichi, il momento della stagione e cosa ti aspetta nella prossima gara.",
    icon: ClipboardCheck,
  },
  {
    id: "method-action",
    label: "Azione",
    title: "Dal dialogo nasce una routine",
    description:
      "Ricevi esercizi brevi da usare nel momento in cui servono, dentro o fuori dal campo.",
    icon: Route,
  },
  {
    id: "method-adapt",
    label: "Adattamento",
    title: "Impara da ciò che succede in campo",
    description:
      "Dopo la gara racconti cosa ha funzionato. La conversazione successiva riparte da quel feedback.",
    icon: Repeat2,
  },
];

export function Testimonials() {
  return (
    <section
      className="border-y border-border bg-card py-16 text-foreground md:py-24"
      id="metodo"
    >
      <div className="container mx-auto px-4 md:px-6">
        <div className="mb-12 max-w-3xl">
          <Reveal
            as="h2"
            variant="up"
            className="font-display max-w-2xl text-4xl font-bold uppercase leading-[0.95] tracking-tight sm:text-5xl"
          >
            Dalla conversazione al campo
          </Reveal>
          <Reveal
            as="p"
            variant="up"
            style={{ animationDelay: "100ms" }}
            className="mt-5 max-w-xl text-lg leading-relaxed text-muted-foreground"
          >
            Anthon parte da ciò che ti è successo, propone una routine e usa il
            tuo feedback per scegliere il passo successivo.
          </Reveal>
        </div>

        <Reveal className="mx-auto grid max-w-4xl grid-cols-1 gap-3">
          {method.map((item, index) => (
            <div
              key={item.id}
              style={{ animationDelay: `${index * 80}ms` }}
              className="reveal-item grid rounded-2xl border border-border bg-background p-6 sm:grid-cols-[auto_1fr] sm:gap-8 sm:p-8"
            >
              <div className="mb-8 flex items-center gap-3 sm:mb-0 sm:flex-col sm:items-start">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-brand-yellow text-[#171714]">
                  <item.icon className="h-6 w-6" />
                </span>
                <span className="text-sm font-semibold text-muted-foreground">
                  {item.label}
                </span>
              </div>
              <div>
                <h3 className="font-display text-2xl font-bold uppercase leading-none sm:text-3xl">
                  {item.title}
                </h3>
                <p className="mt-4 max-w-2xl leading-relaxed text-muted-foreground">
                  {item.description}
                </p>
              </div>
            </div>
          ))}
        </Reveal>
      </div>
    </section>
  );
}
