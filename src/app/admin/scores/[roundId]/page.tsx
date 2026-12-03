'use client'

import { useEffect, useState, useRef } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { createClient } from '@/lib/supabase/client'
import { scoreSchema, type Participant, type Round, type Score } from '@/lib/schemas'
import { z } from 'zod'
import { computeTotal, parsePoints, roundTypeSymbol, type RoundType } from '@/lib/points'

type ScoreEntry = {
  participant: Participant
  score: Score | null
  points: number
  totalPoints: number
}

export default function ScoresAdmin() {
  const params = useParams()
  const roundId = params.roundId as string
  const [round, setRound] = useState<(Round & { leaderboard_id?: string }) | null>(null)
  const [scoreEntries, setScoreEntries] = useState<ScoreEntry[]>([])
  // Raw input text per participant, so partial decimals ("1.", "2,") survive re-render
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  // Participants whose points were typed in this round, in entry order. They stay
  // highlighted (and at the bottom) across saves and reloads for the browser session.
  const [entered, setEntered] = useState<string[]>([])
  const enteredKey = `scores-entered:${roundId}`
  // Participant being edited: while set, only that row is shown. Entering pushes a
  // history entry so the phone's back gesture leaves edit mode instead of the page.
  const [editingId, setEditingId] = useState<string | null>(null)
  const listScrollY = useRef(0)
  const editHistoryPushed = useRef(false)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const [hasChanges, setHasChanges] = useState(false)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date())
  const [nameFilter, setNameFilter] = useState('')
  const [keyboardOffset, setKeyboardOffset] = useState(0)
  const saveBarRef = useRef<HTMLDivElement>(null)
  const supabase = createClient()

  // Track visual viewport to keep save button above the keyboard
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return

    function onViewportChange() {
      const offset = window.innerHeight - (vv!.offsetTop + vv!.height)
      setKeyboardOffset(Math.max(0, offset))
    }

    vv.addEventListener('resize', onViewportChange)
    vv.addEventListener('scroll', onViewportChange)
    return () => {
      vv.removeEventListener('resize', onViewportChange)
      vv.removeEventListener('scroll', onViewportChange)
    }
  }, [])

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(enteredKey) || '[]')
      setEntered(Array.isArray(saved) ? saved : [])
    } catch {
      setEntered([])
    }
  }, [enteredKey])

  useEffect(() => {
    try {
      sessionStorage.setItem(enteredKey, JSON.stringify(entered))
    } catch {
      // Storage unavailable (private mode); highlight still works until reload
    }
  }, [enteredKey, entered])

  useEffect(() => {
    function onPopState() {
      editHistoryPushed.current = false
      setEditingId(null)
      // Back gesture leaves the input focused; drop focus so the keyboard closes with the edit view
      ;(document.activeElement as HTMLElement | null)?.blur()
      // Wait for the full list to render (and the keyboard to settle) before restoring
      requestAnimationFrame(() => requestAnimationFrame(() => window.scrollTo(0, listScrollY.current)))
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  function enterEditMode(participantId: string) {
    if (editingId === participantId) return
    if (!editingId) listScrollY.current = window.scrollY
    setEditingId(participantId)
    if (!editHistoryPushed.current) {
      window.history.pushState({ scoreEdit: true }, '')
      editHistoryPushed.current = true
    }
    requestAnimationFrame(() => window.scrollTo(0, 0))
  }

  function exitEditMode() {
    // popstate does the actual exit, so back button and keyboard close behave the same
    if (editHistoryPushed.current) window.history.back()
  }

  useEffect(() => {
    if (roundId) {
      fetchData()
    }
  }, [roundId])

  // Auto-refresh effect
  useEffect(() => {
    if (!autoRefresh || hasChanges) return

    const interval = setInterval(() => {
      fetchDataSilently()
    }, 10000) // Refresh every 10 seconds

    return () => clearInterval(interval)
  }, [autoRefresh, hasChanges, roundId])

  async function loadEntries(leaderboardId: string, roundType: RoundType | undefined): Promise<ScoreEntry[]> {
    const [participantsResult, roundsResult] = await Promise.all([
      supabase.from('participants').select('*').eq('leaderboard_id', leaderboardId).order('name'),
      supabase.from('rounds').select('id, round_number, round_type').eq('leaderboard_id', leaderboardId)
    ])
    const participants: Participant[] = participantsResult.data || []
    const leaderboardRounds = roundsResult.data || []

    const scoresResult = await supabase
      .from('scores')
      .select('participant_id, round_id, points')
      .in('round_id', leaderboardRounds.map(r => r.id))
    const allScores: Array<{ participant_id: string; round_id: string; points: number }> = scoresResult.data || []

    // In multiplier/divider rounds 1 is the neutral value, so default to it —
    // saving writes every row, and a default 0 would wipe untouched totals.
    const defaultPoints = roundType === 'multiplier' || roundType === 'divider' ? 1 : 0

    const entries = participants.map(participant => {
      const participantScores = allScores.filter(s => s.participant_id === participant.id)
      const existingScore = participantScores.find(s => s.round_id === roundId)
      return {
        participant,
        score: existingScore || null,
        points: existingScore?.points ?? defaultPoints,
        totalPoints: computeTotal(leaderboardRounds, participantScores)
      }
    })

    // Priority sort: participants with no score for this round yet float to the
    // top, so whoever is entering points can see who still needs them. `score`
    // is null only when no row exists for this round (an explicit 0 counts as
    // entered). A stable sort keeps the alphabetical order within each group.
    // Rows typed into since the last save sink further, at render time (see `entryRank`).
    entries.sort((a, b) => Number(a.score !== null) - Number(b.score !== null))

    return entries
  }

  async function fetchData() {
    try {
      // Fetch round first to get leaderboard_id
      const roundResult = await supabase.from('rounds').select('*').eq('id', roundId).single()

      if (roundResult.error || !roundResult.data) {
        console.error('Round not found')
        return
      }

      const entries = await loadEntries(roundResult.data.leaderboard_id, roundResult.data.round_type)

      setRound(roundResult.data)
      setScoreEntries(entries)
      setDrafts({})
      setLastRefresh(new Date())
    } catch (error) {
      console.error('Error fetching data:', error)
      setErrors(['Failed to load data'])
    } finally {
      setLoading(false)
    }
  }

  async function fetchDataSilently() {
    try {
      const leaderboardId = round?.leaderboard_id
      if (!leaderboardId) return

      const entries = await loadEntries(leaderboardId, round.round_type)

      setScoreEntries(entries)
      setLastRefresh(new Date())
    } catch (error) {
      console.error('Error refreshing data:', error)
    }
  }

  function updateScore(participantId: string, points: number) {
    setScoreEntries(prev => prev.map(entry => 
      entry.participant.id === participantId 
        ? { ...entry, points }
        : entry
    ))
    setEntered(prev => prev.includes(participantId) ? prev : [...prev, participantId])
    setHasChanges(true)
    setErrors([])
  }

  async function saveScores() {
    setSaving(true)
    setErrors([])

    try {
      const updates: Array<{ participant_id: string; round_id: string; points: number }> = []
      const validationErrors: string[] = []

      for (const entry of scoreEntries) {
        try {
          const validatedScore = scoreSchema.omit({ 
            id: true, 
            created_at: true, 
            updated_at: true 
          }).parse({
            participant_id: entry.participant.id,
            round_id: roundId,
            points: entry.points
          })
          if (round?.round_type === 'divider' && validatedScore.points === 0) {
            validationErrors.push(`${entry.participant.name}: nevar dalīt ar 0`)
            continue
          }
          updates.push(validatedScore)
        } catch (error) {
          if (error instanceof z.ZodError) {
            validationErrors.push(`${entry.participant.name}: ${error.issues[0].message}`)
          }
        }
      }

      if (validationErrors.length > 0) {
        setErrors(validationErrors)
        return
      }

      const { error } = await supabase
        .from('scores')
        .upsert(updates, { onConflict: 'participant_id,round_id' })

      if (error) throw error

      await fetchData()
      setHasChanges(false)
      ;(document.activeElement as HTMLElement | null)?.blur()
    } catch (error) {
      console.error('Error saving scores:', error)
      setErrors(['Failed to save scores'])
    } finally {
      setSaving(false)
    }
  }

  function entryRank(entry: ScoreEntry) {
    // Entered rows sort after everything else, in the order they were typed in
    const enteredIndex = entered.indexOf(entry.participant.id!)
    if (enteredIndex !== -1) return 2 + enteredIndex
    return entry.score !== null ? 1 : 0
  }

  if (loading) {
    return (
      <div className="p-4 md:p-8 text-center">
        <div className="text-black">Loading...</div>
      </div>
    )
  }

  if (!round) {
    return (
      <div className="p-4 md:p-8">
        <div className="text-center py-12">
          <h2 className="text-2xl font-bold text-black mb-4">Round Not Found</h2>
          <Link
            href="/admin/leaderboards"
            className="text-red-600 hover:underline"
          >
            Back to Leaderboards
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="p-4 pb-24 md:p-8 md:pb-24 min-h-screen bg-gray-50">
      {editingId && (
        <button
          type="button"
          onPointerDown={(e) => e.preventDefault()}
          onClick={exitEditMode}
          className="mb-4 text-red-600 text-lg font-medium py-2"
        >
          ← Atpakaļ uz sarakstu
        </button>
      )}
      <div className={`mb-6 ${editingId ? 'hidden' : ''}`}>
        <div>
          <h2 className="text-xl md:text-2xl font-bold text-black mb-1">
            {round.round_number}{round.name ? ` (${round.name})` : ''}
          </h2>
          {round.round_type && round.round_type !== 'normal' && (
            <p className="inline-block bg-red-600 text-white text-sm font-bold rounded px-2 py-1 mb-2">
              {round.round_type === 'multiplier'
                ? '× Reizinātāja raunds — kopsumma tiek reizināta ar ievadīto skaitli'
                : '÷ Dalītāja raunds — kopsumma tiek dalīta ar ievadīto skaitli'}
            </p>
          )}
          <Link
            href={round.leaderboard_id ? `/admin/leaderboards/${round.leaderboard_id}` : '/admin'}
            className="text-red-600 hover:underline text-sm md:text-base"
          >
            ← Atpakaļ
          </Link>
        </div>
      </div>

      {/* Fixed bottom save bar — uses visualViewport to stay above keyboard */}
      <div
        ref={saveBarRef}
        className="fixed left-0 right-0 z-10 bg-white border-t border-gray-200 px-4 py-3 shadow-[0_-2px_10px_rgba(0,0,0,0.1)]"
        style={{ bottom: `${keyboardOffset}px` }}
      >
        <button
          // Keep the score input focused so tapping save doesn't drop the keyboard mid-tap
          onPointerDown={(e) => e.preventDefault()}
          onClick={saveScores}
          disabled={!hasChanges || saving}
          className="w-full bg-green-600 text-white px-6 py-3 rounded-lg font-medium hover:bg-green-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-lg"
        >
          {saving ? 'Saglabā...' : 'Saglabāt'}
        </button>
      </div>

      {errors.length > 0 && (
        <div className="bg-red-100 border border-red-400 text-red-700 px-4 py-3 rounded mb-4">
          <ul>
            {errors.map((error, index) => (
              <li key={index}>{error}</li>
            ))}
          </ul>
        </div>
      )}

      {hasChanges && !editingId && (
        <div className="bg-yellow-100 border border-yellow-400 text-yellow-700 px-4 py-3 rounded mb-4">
          You have unsaved changes. Click "Save All Scores" to save your changes.
        </div>
      )}

      {scoreEntries.length === 0 ? (
        <div className="text-center py-12 bg-gray-50 rounded-lg">
          <p className="text-black text-lg mb-4">No participants found</p>
          <Link
            href="/admin/participants"
            className="text-red-600 hover:underline"
          >
            Add participants first
          </Link>
        </div>
      ) : (
        <div>
          {/* Search Filter */}
          <div className={`mb-4 ${editingId ? 'hidden' : ''}`}>
            <div className="relative max-w-md">
              <input
                type="text"
                placeholder="Search..."
                value={nameFilter}
                onChange={(e) => setNameFilter(e.target.value)}
                className="w-full border border-black rounded-lg px-3 py-2 pr-10 text-black focus:outline-none focus:ring-2 focus:ring-red-600"
              />
              {nameFilter ? (
                <button
                  type="button"
                  onClick={() => setNameFilter('')}
                  className="absolute right-3 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400 hover:text-black"
                >
                  <svg fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              ) : (
                <svg
                  className="absolute right-3 top-1/2 transform -translate-y-1/2 w-5 h-5 text-gray-400"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
                </svg>
              )}
            </div>
            {nameFilter && (
              <p className="text-sm text-gray-600 mt-2">
                Showing {scoreEntries.filter(entry => entry.participant.name.toLowerCase().includes(nameFilter.toLowerCase())).length} of {scoreEntries.length} participants
              </p>
            )}
          </div>

          <div className="space-y-2">
            {[...scoreEntries]
              // Order: no score yet, then saved, then rows typed in this session at the very
              // bottom (saving writes every row, so after one save "typed" is what tells them
              // apart). Edit mode shows one row, so the move happens on return to the list.
              .sort((a, b) => entryRank(a) - entryRank(b))
              .filter(entry => editingId
                ? entry.participant.id === editingId
                : entry.participant.name.toLowerCase().includes(nameFilter.toLowerCase())
              )
              .map((entry) => {
              const isTouched = entered.includes(entry.participant.id!)
              return (
              <div
                key={entry.participant.id}
                className={`rounded-lg p-4 flex items-center justify-between transition-colors shadow-sm border-l-8 ${
                  isTouched ? 'bg-green-100 border-green-600' : 'bg-white border-transparent hover:bg-gray-100'
                }`}
              >
                <div className="flex items-center gap-4">
                  <span className="text-black font-medium text-lg">
                    {entry.participant.name}
                  </span>
                  <span className="text-gray-500 text-sm">
                    ({entry.totalPoints})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    // preventDefault keeps focus in the score input, so the keyboard stays open
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => updateScore(entry.participant.id!, entry.points * -1)}
                    className="w-10 h-10 border border-gray-300 rounded-lg text-black hover:bg-gray-100 transition-colors flex items-center justify-center font-bold text-lg"
                    title="Toggle positive/negative"
                  >
                    {entry.points >= 0 ? '+' : '−'}
                  </button>
                  {round.round_type && round.round_type !== 'normal' && (
                    <span className="text-red-600 font-bold text-xl">{roundTypeSymbol(round.round_type)}</span>
                  )}
                  <input
                    type="text"
                    value={drafts[entry.participant.id!] ?? String(Math.abs(entry.points))}
                    onChange={(e) => {
                      const raw = e.target.value
                      // Allow partial decimals like "1." or "2," while typing; block anything else
                      if (!/^\d*([.,]\d{0,2})?$/.test(raw)) return
                      setDrafts(prev => ({ ...prev, [entry.participant.id!]: raw }))
                      const val = parsePoints(raw) ?? 0
                      updateScore(entry.participant.id!, entry.points < 0 ? -val : val)
                    }}
                    onBlur={() => {
                      setDrafts(prev => {
                        const next = { ...prev }
                        delete next[entry.participant.id!]
                        return next
                      })
                      exitEditMode()
                    }}
                    onFocus={(e) => {
                      e.currentTarget.select()
                      enterEditMode(entry.participant.id!)
                    }}
                    onClick={(e) => e.currentTarget.select()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur()
                        saveScores()
                      }
                    }}
                    className={`w-20 border rounded-lg px-3 py-2 text-center text-black focus:outline-none focus:ring-2 focus:ring-red-600 text-lg ${
                      isTouched ? 'border-green-600 bg-white font-bold' : 'border-gray-300'
                    }`}
                    inputMode="decimal"
                    placeholder="0"
                  />
                </div>
              </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}

