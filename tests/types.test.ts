import { expect, expectTypeOf, test } from 'vitest'
import type {
  ContentMapperDefinition,
  runContentMapper,
  TransformResult,
} from '../src/index.ts'

interface Project {
  strict: boolean
}

type Definition<State> = ContentMapperDefinition<object, State>

const base = {
  diagnosticSource: 'demo',
  transform: (): TransformResult => ({ text: '', extension: '.ts' }),
}

// Checked by `tsc`; calling the runner here would take over stdin and stdout.
test('requires project state unless it may be undefined', () => {
  const stateless: ContentMapperDefinition = base
  const optional: Definition<Project | undefined> = {
    ...base,
    openProject: () => ({}),
  }
  const required: Definition<Project> = {
    ...base,
    openProject: () => ({ project: { strict: true } }),
  }
  // @ts-expect-error -- `openProject` is missing
  const missingHandler: Definition<Project> = base
  const missingProject: Definition<Project> = {
    ...base,
    // @ts-expect-error -- `project` is missing
    openProject: () => ({}),
  }
  expect([
    stateless,
    optional,
    required,
    missingHandler,
    missingProject,
  ]).toHaveLength(5)
})

test('infers project state from openProject', () => {
  const check = (run: typeof runContentMapper): void => {
    run({
      ...base,
      openProject(params) {
        expectTypeOf(params.projectHandle).toEqualTypeOf<string>()
        return { project: { strict: true } }
      },
      transform(params, context) {
        expectTypeOf(params.content).toEqualTypeOf<string>()
        expectTypeOf(context.project).toEqualTypeOf<Project>()
        return base.transform()
      },
    })
  }
  expect(check).toBeTypeOf('function')
})
