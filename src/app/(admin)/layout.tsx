import { MotionProvider } from "@/components/providers/motion-provider";

export default function AdminGroupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <MotionProvider>{children}</MotionProvider>;
}
