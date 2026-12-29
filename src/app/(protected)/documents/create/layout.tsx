import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Create Document",
    description: "Draft a new encrypted union document. Your document is encrypted when you save it.",
};

export default function CreateDocumentLayout({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}
