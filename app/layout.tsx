import type { Metadata } from "next";
import "./style.css";

export const metadata: Metadata = {
  title: "Ryo English",
  description: "英検2級の単語学習と確認テスト",
  robots: { index: false, follow: false },
};

export default function Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="ja"><body>{children}</body></html>;
}
