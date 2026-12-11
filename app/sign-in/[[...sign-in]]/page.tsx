import { SignIn } from "@clerk/nextjs";

// @next-codemod-ignore Cache Components adoption: this segment temporarily allows blocking.

export default function SignInPage() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-paper">
      <SignIn />
    </main>
  );
}
