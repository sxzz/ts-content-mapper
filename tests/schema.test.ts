import { readFileSync } from 'node:fs'
import ts from 'typescript'
import schemaJson from 'typescript-next/schemas/contentmapper.schema.json' with { type: 'json' }
import { expect, test } from 'vitest'
import {
  DiagnosticDirectivePolicy,
  SpanMapFeature,
  SpanMapKind,
} from '../src/index.ts'

interface Schema {
  $ref?: string
  type?: string | string[]
  title?: string
  const?: number
  enum?: Array<string | number>
  properties?: Record<string, Schema>
  required?: string[]
  items?: Schema | Schema[]
  minItems?: number
  anyOf?: Schema[]
  oneOf?: Schema[]
  allOf?: Schema[]
}

interface Member {
  type: string
  optional: boolean
}

const schema = schemaJson as unknown as {
  'x-methods': Record<string, unknown>
  definitions: Record<string, Schema>
}

/** Schema definitions whose names differ from ours. */
const renamed: Record<string, string> = {
  Diagnostic: 'ContentMapperDiagnostic',
  OptionDiagnosticResult: 'OptionDiagnostic',
  SpanMapFeature: 'SpanMapFeatures',
  SpanMapSegment: 'SpanMapping',
  SupplementalOutput: 'MappedOutput',
}

/** Used by the TypeScript API only, never sent to or by a mapper. */
const hostOnly = new Set([
  'SpanMapFidelity',
  'SpanMapOffset',
  'SpanMapPosition',
  'SpanMapRange',
  'SpanMapSourceSegment',
  'SpanMapTextRange',
])

/** Numeric enums, compared by value because we declare them as objects. */
const enums = new Set([
  'DiagnosticDirectivePolicy',
  'SpanMapFeature',
  'SpanMapKind',
])

const source = ts.createSourceFile(
  'protocol.ts',
  readFileSync(new URL('../src/protocol.ts', import.meta.url), 'utf8'),
  ts.ScriptTarget.Latest,
  true,
)
const declarations = new Map(
  source.statements
    .filter(
      (node) =>
        ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node),
    )
    .map((node) => [node.name.text, node]),
)

test('handles every method in the schema', () => {
  expect(Object.keys(schema['x-methods']).toSorted()).toEqual([
    'closeProject',
    'initialize',
    'openProject',
    'transform',
  ])
})

test('enum values match the schema', () => {
  const { definitions } = schema
  expect(SpanMapKind).toEqual(titledValues(definitions.SpanMapKind!.oneOf))
  expect(SpanMapFeature).toEqual(
    titledValues(definitions.SpanMapFeature!.anyOf),
  )
  expect(Object.values(DiagnosticDirectivePolicy)).toEqual(
    definitions.DiagnosticDirectivePolicy!.enum,
  )
})

test.each(
  Object.keys(schema.definitions).filter(
    (name) => !hostOnly.has(name) && !enums.has(name),
  ),
)('%s matches the schema', (name) => {
  const definition = schema.definitions[name]!
  const declaration = declarations.get(renamed[name] ?? name)
  expect(declaration, 'missing from src/protocol.ts').toBeDefined()

  if (definition.enum) {
    expect(typeText((declaration as ts.TypeAliasDeclaration).type)).toBe(
      renderSchema(definition),
    )
  } else {
    expect(declaredMembers(declaration!)).toEqual(schemaMembers(definition))
  }
})

test('virtual extensions match the schema', () => {
  const declaration = declarations.get('VirtualExtension')
  const { extension } = schema.definitions.MappedOutput!.properties!
  expect(typeText((declaration as ts.TypeAliasDeclaration).type)).toBe(
    union(extension!.enum!.map((item) => `'${item}'`)),
  )
})

function titledValues(entries: Schema[] = []): Record<string, number> {
  return Object.fromEntries(
    entries
      .filter((entry) => entry.title !== undefined)
      .map((entry) => [entry.title!, entry.const!]),
  )
}

function schemaMembers(definition: Schema): Record<string, Member> {
  if (definition.$ref) return schemaMembers(resolve(definition.$ref))
  if (definition.allOf) {
    return Object.assign({}, ...definition.allOf.map(schemaMembers))
  }
  if (Array.isArray(definition.items)) {
    return Object.fromEntries(
      definition.items.map((item, index) => [
        item.title!,
        { type: renderSchema(item), optional: index >= definition.minItems! },
      ]),
    )
  }
  return Object.fromEntries(
    Object.entries(definition.properties!).map(([name, property]) => [
      name,
      {
        type: renderSchema(property),
        optional: !definition.required?.includes(name),
      },
    ]),
  )
}

function declaredMembers(
  node: ts.InterfaceDeclaration | ts.TypeAliasDeclaration,
): Record<string, Member> {
  if (ts.isTypeAliasDeclaration(node)) {
    const tuple = ts.isTypeOperatorNode(node.type) ? node.type.type : node.type
    return Object.fromEntries(
      (tuple as ts.TupleTypeNode).elements.map((element) => {
        const member = element as ts.NamedTupleMember
        return [member.name.text, toMember(member)]
      }),
    )
  }
  const inherited = (node.heritageClauses ?? [])
    .flatMap((clause) => [...clause.types])
    .map((type) => declaredMembers(declarations.get(type.getText())!))
  return Object.assign(
    {},
    ...inherited,
    Object.fromEntries(
      node.members.map((member) => [
        member.name!.getText(),
        toMember(member as ts.PropertySignature),
      ]),
    ),
  )
}

function toMember(node: ts.PropertySignature | ts.NamedTupleMember): Member {
  return { type: typeText(node.type!), optional: !!node.questionToken }
}

/** Type text with union members sorted and formatting removed. */
function typeText(node: ts.TypeNode): string {
  // The schema leaves these untyped; we expose friendlier types.
  const text = node.getText()
  if (text === 'Options' || text === 'Record<string, unknown>') return 'unknown'
  if (ts.isUnionTypeNode(node)) return union(node.types.map(typeText))
  if (ts.isArrayTypeNode(node)) return `Array<${typeText(node.elementType)}>`
  if (ts.isTypeReferenceNode(node) && text.startsWith('Array<')) {
    return `Array<${typeText(node.typeArguments![0]!)}>`
  }
  return text
}

function renderSchema(value: Schema): string {
  if (value.$ref) {
    const name = value.$ref.split('/').at(-1)!
    return renamed[name] ?? name
  }
  if (value.anyOf) return union(value.anyOf.map(renderSchema))
  if (value.properties) throw new Error('Inline object types are not supported')
  if (value.type === undefined) return 'unknown'
  if (value.enum) {
    // The extension list is inline in the schema but named in our types.
    return value.enum.includes('.ts')
      ? 'VirtualExtension'
      : union(value.enum.map((item) => `'${item}'`))
  }
  // Mappers may send `null` mappings, but the SDK deliberately does not.
  const type = [value.type].flat().find((item) => item !== 'null')!
  if (type === 'array') return `Array<${renderSchema(value.items as Schema)}>`
  return type === 'integer' ? 'number' : type
}

function union(types: string[]): string {
  return types.toSorted().join(' | ')
}

function resolve(ref: string): Schema {
  return schema.definitions[ref.split('/').at(-1)!]!
}
