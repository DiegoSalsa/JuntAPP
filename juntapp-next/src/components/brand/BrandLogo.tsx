import Image from 'next/image';

type BrandLogoProps = { className?: string; dark?: boolean };

export default function BrandLogo({ className, dark = false }: BrandLogoProps) {
  return <Image
    className={className}
    src={dark ? '/brand/logo-horizontal-dark.svg' : '/brand/logo-horizontal.svg'}
    alt="JuntAPP"
    width={148}
    height={42}
    unoptimized
  />;
}
