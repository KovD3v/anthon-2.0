import { cn } from "@/lib/utils";

export function PageWrapper({
  children,
  className,
  motion = true,
}: {
  children: React.ReactNode;
  className?: string;
  motion?: boolean;
}) {
  return (
    <div className={cn(motion && "enter-fade", className)}>{children}</div>
  );
}
