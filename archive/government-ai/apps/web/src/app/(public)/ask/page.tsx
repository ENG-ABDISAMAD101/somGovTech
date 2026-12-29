'use client'

import { FormEvent, useState } from 'react'
import Link from 'next/link'
import { MINISTRIES } from '@somgov/shared'
import { Button, SelectInput, TextArea } from '@somgov/ui'
import { useI18n } from '@/lib/i18n'

const API = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000'

export default function AskPage() {
  const { t } = useI18n()
  const [ministryId, setMinistryId] = useState('min-general')
  const [message, setMessage] = useState('Waa maxay muddada canshuurta baabuurka?')
  const [answer, setAnswer] = useState<any>(null)

  async function submit(event: FormEvent) {
    event.preventDefault()
    const response = await fetch(`${API}/public/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, ministryId }),
    })
    setAnswer(await response.json())
  }

  return (
    <div className="paper-bg min-h-screen px-6 py-10">
      <div className="mx-auto max-w-2xl">
        <Link href="/" className="text-sm text-tide">SOMGOV</Link>
        <h1 className="mt-4 font-serif text-5xl text-pine">{t('public.chat')}</h1>
        <p className="mt-2 text-pine/70">Public documents only. Plates and personal tax records stay off this page.</p>
        <form onSubmit={submit} className="mt-6 space-y-3 rounded-[28px] bg-white p-5">
          <SelectInput className="border-pine/10 bg-white text-pine" value={ministryId} onChange={(event) => setMinistryId(event.target.value)}>
            {MINISTRIES.map((ministry) => <option key={ministry.id} value={ministry.id}>{ministry.name}</option>)}
          </SelectInput>
          <TextArea className="border-pine/10 bg-white text-pine" value={message} onChange={(event) => setMessage(event.target.value)} />
          <Button variant="paper">{t('action.search')}</Button>
        </form>
        {answer ? (
          <article className="mt-4 rounded-[28px] bg-white p-5 text-sm text-pine">
            <p className="whitespace-pre-wrap">{answer.text}</p>
            {(answer.citations ?? []).map((citation: any) => (
              <p key={`${citation.documentId}-${citation.section}`} className="mt-3 text-tide">{citation.documentTitle} § {citation.section}</p>
            ))}
          </article>
        ) : null}
      </div>
    </div>
  )
}
