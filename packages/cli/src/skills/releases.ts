import type { SkillMarker } from './tree';

/**
 * The skill of each earlier release, for copies that carry no marker: those `npx skills add` makes from the repository,
 * and those the 0.1.0 README told users to make by hand (D272, D401). A copy that holds the files of one release byte for
 * byte is an old copy that nobody edited, so `status` calls it outdated and `install` updates it.
 *
 * Every release adds the one before it (docs/releasing.md, step 3); skills-release-copies.test.ts fails until it does.
 * `sha256` is `treeSha256` of `git archive v<version>:skills/smokejumper`, `files` its paths.
 */
export const SKILL_RELEASES: Record<string, readonly SkillMarker[]> = {
  smokejumper: [
    {
      version: '0.1.0',
      sha256: '44961478745730aa0f9c5d9442fe267c324176914cf9e50ef238fc42cc363265',
      files: [
        'SKILL.md',
      ],
    },
    {
      version: '0.2.0',
      sha256: '3a4ced27ad66f514e6888b2680cd5db86763d36b90d54e8ac9b6bb3994ac6ef6',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/commands.md',
        'references/qa-change.md',
        'references/review.md',
      ],
    },
    {
      version: '0.3.0',
      sha256: '4493efeb110ad62af86cf8aea49da08e88d1ef2a9317960b89480d9fb306319f',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/commands.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
    {
      version: '0.4.0',
      sha256: '8485ecdf51f1717a28c37f5e59cf325402694532fa161eb8ec51f0dcb052d3fe',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/commands.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
    {
      version: '0.5.0',
      sha256: '48a047ad320dd93a24793e9021291c0ed8d54db8ce0375e6c715197231350d71',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/commands.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
    {
      version: '0.6.0',
      sha256: '5f5805270424e45db85184af32ce7d484c08c489f70dcafbe67da26e83bd8f15',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/commands.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
    {
      version: '0.7.0',
      sha256: 'dc46b586b90e3edbbf15854c8d380ed09fbf58ef54526b03ae8cb77ee3424c5d',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/ci.md',
        'references/commands.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
    {
      version: '0.8.0',
      sha256: '34ae1888aeaf8554d1e70968549023549c7d4eccfd83835f4d9cb7917d517266',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/ci.md',
        'references/commands.md',
        'references/levels.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
    {
      version: '0.8.1',
      sha256: '079b2afebf7fd43f1e89283de419399a829f8522733418e12b9a62616f356db3',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/ci.md',
        'references/commands.md',
        'references/levels.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
    {
      version: '0.8.2',
      sha256: '5f65989967f5384b56a9dc1961db156a86235634ab9a47abd2646ee7d0633af9',
      files: [
        'SKILL.md',
        'references/analyze.md',
        'references/answer.md',
        'references/bootstrap-specs.md',
        'references/checklist.md',
        'references/ci.md',
        'references/commands.md',
        'references/levels.md',
        'references/qa-change.md',
        'references/refresh-specs.md',
        'references/review.md',
      ],
    },
  ],
};
