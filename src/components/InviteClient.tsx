'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { joinSecureInvite } from "@/lib/client-actions/unions";
import { useAuth } from "@/context/AuthContext";
import { Loader2, CheckCircle2, XCircle } from "lucide-react";
import { useTranslations } from "next-intl";
import { useErrorText } from "@/i18n/use-error-text";
import { STORAGE_KEYS } from "@/lib/constants";

export default function InviteClient({ inviteId, unionName }: { inviteId: string, unionName: string }) {
    const t = useTranslations('inviteClient');
    const errText = useErrorText();
    const [status, setStatus] = useState<'idle' | 'validating' | 'joining' | 'success' | 'error'>('idle');
    const [errorMsg, setErrorMsg] = useState('');
    const [privateKeyStr, setPrivateKeyStr] = useState('');
    const { user, loading } = useAuth();
    const router = useRouter();

    const stashKey = `${STORAGE_KEYS.INVITE_KEY_PREFIX}${inviteId}`;

    useEffect(() => {
        // 1. Extract the invite's private key. It normally arrives in the URL
        //    fragment, which the browser never sends to the server. If the
        //    recipient had to log in or sign up first, the fragment is gone by
        //    the time they come back, so fall back to the copy stashed in
        //    sessionStorage by handleJoin below.
        if (typeof window !== 'undefined') {
            const hash = window.location.hash.substring(1); // Remove '#'
            try {
                let decoded: string | null = null;
                if (hash) {
                    // URL fragment is Base64(JSON(JWK)); decode and validate as
                    // JSON, then hand the raw JSON string to joinSecureInvite.
                    decoded = atob(hash);
                } else {
                    decoded = sessionStorage.getItem(stashKey);
                }
                if (!decoded) {
                    // Reads window.location.hash, so it can only run after mount.
                    // eslint-disable-next-line react-hooks/set-state-in-effect
                    setStatus('error');
                    setErrorMsg(t("missingKey"));
                    return;
                }
                JSON.parse(decoded);
                setPrivateKeyStr(decoded);
                setStatus('validating');
            } catch {
                setStatus('error');
                setErrorMsg(t("corrupted"));
            }
        }
    }, [t, stashKey]);

    const handleJoin = async () => {
        if (!user) {
            // Send them to log in / sign up, then back here. The key must NOT
            // go into the redirect URL: `encodeURIComponent` would turn the
            // `#` into `%23`, making the key part of the /login query string —
            // which IS sent to the server (and its logs). Keep it in
            // sessionStorage instead; it stays in this tab and is cleared once
            // the invite is used.
            sessionStorage.setItem(stashKey, privateKeyStr);
            const returnUrl = encodeURIComponent(`/invite/${inviteId}`);
            router.push(`/login?redirectTo=${returnUrl}`);
            return;
        }

        setStatus('joining');
        try {
            await joinSecureInvite(inviteId, privateKeyStr);
            sessionStorage.removeItem(stashKey);
            setStatus('success');
            setTimeout(() => {
                router.push('/dashboard');
            }, 1000);
        } catch (e) {
            setStatus('error');
            setErrorMsg(errText(e, t("failedJoin")));
        }
    };

    if (loading) return <div>{t("loading")}</div>;

    if (status === 'error') {
        return (
            <Card className="w-full max-w-md border-destructive">
                <CardHeader>
                    <CardTitle className="text-destructive flex items-center gap-2">
                        <XCircle /> {t("errorTitle")}
                    </CardTitle>
                    <CardDescription>{errorMsg}</CardDescription>
                </CardHeader>
                <CardFooter>
                    <Button variant="outline" onClick={() => router.push('/')}>{t("goHome")}</Button>
                </CardFooter>
            </Card>
        );
    }

    if (status === 'success') {
        return (
            <Card className="w-full max-w-md border-green-500">
                <CardHeader>
                    <CardTitle className="text-green-600 flex items-center gap-2">
                        <CheckCircle2 /> {t("successTitle")}
                    </CardTitle>
                    <CardDescription>{t("redirecting", { unionName })}</CardDescription>
                </CardHeader>
            </Card>
        );
    }

    return (
        <Card className="w-full max-w-md">
            <CardHeader>
                <CardTitle className="text-center">{t("joinTitle", { unionName })}</CardTitle>
                <CardDescription className="text-center">
                    {t("invited")}
                </CardDescription>
            </CardHeader>
            <CardContent className="text-center py-6">
                <div className="bg-muted p-4 rounded-full w-16 h-16 mx-auto flex items-center justify-center mb-4 text-2xl">
                    🏢
                </div>
                {user ? (
                    <p className="text-sm text-muted-foreground">
                        {t.rich("joiningAs", {
                            name: user.displayName ?? "",
                            strong: (chunks) => <span className="font-semibold text-foreground">{chunks}</span>,
                        })}
                    </p>
                ) : (
                    <p className="text-sm text-yellow-600 bg-yellow-50 p-2 rounded">
                        {t("mustLogin")}
                    </p>
                )}
            </CardContent>
            <CardFooter>
                <Button
                    className="w-full"
                    size="lg"
                    onClick={handleJoin}
                    disabled={status === 'joining' || status === 'idle'} // Idle means key not parsed yet
                >
                    {status === 'joining' && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    {user ? t("accept") : t("loginButton")}
                </Button>
            </CardFooter>
        </Card>
    );
}
