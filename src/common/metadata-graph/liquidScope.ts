/*
 * Copyright (c) Microsoft Corporation. All rights reserved.
 * Licensed under the MIT License. See License.txt in the project root for license information.
 */

import { Liquid } from "liquidjs";

/** A value that's known without running the site. */
export type LiquidValue = string | readonly string[];

/** Every value that each variable can have. A variable can have several, such as one for each branch of a condition. */
export type LiquidVariables = ReadonlyMap<string, readonly LiquidValue[]>;

// Content can be large, malformed, or minified, so the work that one file causes is limited.
const MAX_EXPRESSION_LENGTH = 2000;
const MAX_VALUE_LENGTH = 500;
const MAX_LIST_LENGTH = 100;
const MAX_VALUES = 50;
const MAX_VARIABLES = 200;
const MAX_EVALUATIONS = 5000;
const MEMORY_LIMIT = 100000;

const QUOTED_TEXT_PATTERN = /"[^"]*"|'[^']*'/g;
const NAME_PATTERN = /[a-z_][\w-]*/gi;

/** Power Pages filters that don't change which item a name or path refers to. */
const NEUTRAL_FILTERS = [
    "escape", "h", "html_safe_escape", "xml_escape", "url_escape", "string", "path", "path_and_query", "add_query", "remove_query"
];

function createEngine(): Liquid {
    const engine = new Liquid({
        // Expressions that depend on the visitor or on data fail, instead of being treated as empty.
        strictVariables: true,
        strictFilters: true,
        // The default filter still provides its value when the variable is unknown.
        lenientIf: true,
        ownPropertyOnly: true,
        memoryLimit: MEMORY_LIMIT
    });
    NEUTRAL_FILTERS.forEach(name => engine.registerFilter(name, (value: unknown) => value));
    return engine;
}

const engine = createEngine();

function toLiquidValue(value: unknown): LiquidValue | undefined {
    const isText = (item: unknown): item is string => typeof item === "string" && item !== "" && item.length <= MAX_VALUE_LENGTH;
    if (Array.isArray(value)) {
        const items = value.slice(0, MAX_LIST_LENGTH).filter(isText);
        return items.length ? items : undefined;
    }
    return isText(value) ? value : undefined;
}

/**
 * Combines alternatives in order, up to a limit.
 */
export function combine<T, U>(starts: readonly T[], ends: readonly U[], join: (start: T, end: U) => T): T[] {
    const combinations: T[] = [];
    for (const start of starts) {
        for (const end of ends) {
            if (combinations.length === MAX_VALUES) {
                return combinations;
            }
            combinations.push(join(start, end));
        }
    }
    return combinations;
}

/**
 * Tracks the variables of a template, and works out the values that don't depend on the visitor or on data.
 */
export class LiquidScope {
    /** Names that have been used without a known value. An including template might provide one. */
    public readonly unknownNames = new Set<string>();
    private readonly variables: Map<string, readonly LiquidValue[]>;
    private evaluationCount = 0;

    constructor(variables?: LiquidVariables) {
        this.variables = new Map(variables);
    }

    /**
     * Adds values to a variable, and keeps the values that it had.
     */
    public add(name: string, values: readonly LiquidValue[]): void {
        const current = this.variables.get(name) ?? [];
        const added = values.filter(value => !current.some(other => String(other) === String(value)));
        if (added.length && (current.length || this.variables.size < MAX_VARIABLES)) {
            this.variables.set(name, [...current, ...added].slice(0, MAX_VALUES));
        }
    }

    /**
     * Gets a copy of the variables with more values, such as the parameters of an included template.
     */
    public getVariablesWith(parameters: LiquidVariables): LiquidVariables {
        return new Map([...this.variables, ...parameters]);
    }

    /**
     * Works out what an expression can be, including its filters.
     * @param expression Liquid expression, such as `'Header' | append: suffix`.
     * @returns Possible values. Empty when the expression depends on something that isn't known.
     */
    public evaluate(expression: string): LiquidValue[] {
        if (expression.length > MAX_EXPRESSION_LENGTH || this.evaluationCount >= MAX_EVALUATIONS) {
            return [];
        }
        const names = new Set(expression.replace(QUOTED_TEXT_PATTERN, " ").match(NAME_PATTERN));
        let scopes: Record<string, LiquidValue>[] = [{}];
        let canBeText = /['"]/.test(expression);
        names.forEach(name => {
            const values = this.variables.get(name);
            if (values) {
                canBeText = true;
                scopes = combine(scopes, values, (scope, value) => ({ ...scope, [name]: value }));
            } else {
                this.unknownNames.add(name);
            }
        });
        if (!canBeText) {
            return [];
        }

        this.evaluationCount += scopes.length;
        const results = new Map<string, LiquidValue>();
        for (const scope of scopes) {
            try {
                const value = toLiquidValue(engine.evalValueSync(expression, scope));
                if (value !== undefined) {
                    results.set(String(value), value);
                }
            } catch {
                // The value can't be known, or the expression isn't valid.
            }
        }
        return [...results.values()];
    }

    /**
     * Works out what an expression can be, without lists.
     */
    public evaluateText(expression: string): string[] {
        return this.evaluate(expression).filter((value): value is string => typeof value === "string");
    }
}
