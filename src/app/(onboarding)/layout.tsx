import { MotionProvider } from "@/components/providers/motion-provider";

export default function OnboardingGroupLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <MotionProvider>{children}</MotionProvider>;
}
