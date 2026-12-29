import type { Metadata } from "next";

export const metadata: Metadata = {
    title: "Document Editor",
    description: "Edit your encrypted union document.",
};

export default function DocumentLayout({ children }: { children: React.ReactNode }) {
    return <>{children}</>;
}
