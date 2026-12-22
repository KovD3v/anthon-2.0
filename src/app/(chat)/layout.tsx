import { MotionProvider } from "@/components/providers/motion-provider";

export default function ChatGroupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <MotionProvider>{children}</MotionProvider>;
}
