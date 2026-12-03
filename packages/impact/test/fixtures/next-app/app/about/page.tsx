'use client';

import dynamic from 'next/dynamic';

const Map = dynamic(() => import('../../components/Map'), { ssr: false });

export default function AboutPage() {
  return (
    <section>
      <h1>About us</h1>
      <Map />
    </section>
  );
}
