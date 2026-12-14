# Dice notation

A roll is written as one expression: dice groups joined by arithmetic. Type it after `/roll`
(for example `/roll 4d6kh3+2`) or inside double square brackets in a sentence
(`I hit for [[2d6+3]] damage`).

A roll either **adds up** its dice (total mode) or **counts successes** (success mode). A roll counts
successes when it holds a success rule (`cs`, `cse`, `cso` or `cf`), or when the world's dice
setting for the channel is success counting; that setting still needs a per-die rule in the roll
(`t<N>`, `cs`, `cf`, `cse` or `cso`), or the roll is refused. Forms that only work when a roll counts
successes are marked "success only". In total mode the chat accepts them but ignores them, and tells you
in a private message which parts it ignored.

When a roll counts successes, the dice are pooled and the arithmetic and the functions (`min` and
`max` included) have no effect on the result. The chat tells you in a private message which of those parts it ignored.

## Forms

| Form | Meaning | Example |
|---|---|---|
| `NdS` | Roll N dice with S sides each. | `3d8` |
| `+` `-` `*` `/` and `( )` | Arithmetic on dice groups and whole numbers. `*` and `/` bind tighter than `+` and `-`. A leading `-` negates. `/` drops the remainder (toward zero), except inside `floor`, `ceil` and `round`, which see the whole fraction. Dividing by zero gives 0. Total mode only: a roll that counts successes ignores arithmetic. | `(1d8+2)*2` |
| `kh<N>` `kl<N>` | Keep the N highest or lowest dice. | `4d6kh3` |
| `dh<N>` `dl<N>` | Drop the N highest or lowest dice. | `5d6dl1` |
| `r<cmp><N>` | Reroll every die that matches, again and again until none does. `cmp` is `>=`, `<=`, `>`, `<` or `=`; with no `cmp` it is `>=`. | `4d6r<=1` |
| `ro<cmp><N>` | Reroll each matching die once. | `4d6ro<=2` |
| `!` | Explode: a die that rolls its highest value adds another die. Add `<cmp><N>` to explode on other values, or a bare `<N>` to explode on `N` or more. | `3d6!` |
| `!!` | Compound explode: the extra dice are added into the same die. | `3d6!!` |
| `!p` | Penetrate explode: each extra die counts one less. | `3d10!p>=9` |
| `mn<N>` `mx<N>` | Raise every kept die to at least N, or lower it to at most N. One of each per group. | `4d6mn2mx5` |
| `cs<cmp><N>` | Success only. Count the dice that match as successes. With no `cmp` it is `>=`. | `6d10cs>=7` |
| `cf<cmp><N>` | Success only. The matching dice are failures, so every other die counts as a success. | `6d10cf<=1` |
| `cse` `cso` | Success only. Count the even dice, or the odd dice. | `6d10cse` |
| `t<N>` | A target. In total mode it is the difficulty the total is compared with. In success mode it is the number a die must reach to count (it replaces `cs`). | `1d20t15` |
| `e<N>` | Success only. Spend N expertise points. One point moves one die one face toward better. It works on numeric dice only. | `6d10cs>=7e2` |
| `rs<N>` | Success only. The roll passes when it has at least N net successes. | `6d10cs>=7rs3` |
| `xs<N>[:extra[:counter]]` | Success only. A die at or past N (at or below N when low wins) is a critical success: it adds `extra` successes (default 1) and `counter` to the positive tally (default 1). | `6d10cs>=7xs10` |
| `xf<N>[:lost[:counter]][!]` | Success only. A die at or below N (at or above N when low wins) is a critical failure: it takes away `lost` successes (default 1) and adds `counter` to the negative tally (default 1). A trailing `!` lets the net count go below zero. | `6d10cs>=7xf1` |
| `tr<N>[:value][label]` | Add a result tier that starts at margin N, with an optional value and label. Repeat it for more tiers. The margin is the total minus `t<N>` in total mode (turned round when low wins), and the net successes minus `rs<N>` in success mode. Without that number no tier shows. | `1d20t15tr5[Great]` |
| `[label]` | Name a dice group or a whole number, so the result shows it as a labelled part. | `2d6[fire]+3[bonus]` |
| `floor(x)` `ceil(x)` `round(x)` `abs(x)` | `floor`, `ceil` and `round` make a whole number of their value, and `/` inside them keeps its fraction, so `ceil(7/2)` is 4, `floor(7/2)` is 3 and `round(7/2)` is 4. `round` takes a half away from zero, so `round(-7/2)` is -4. `abs` drops the sign. Total mode only. | `ceil(7/2)` |
| `min(a, b, ...)` `max(a, b, ...)` | The smallest or largest of two or more values. Total mode only. | `max(1d6, 1d8)` |
| `best(a, b, ...)` | Roll every branch and keep the best total for the channel's direction (highest when high wins). Total mode only. | `best(1d20, 1d20)` |

## Ignored parts

`e`, `rs`, `xs` and `xf` only mean something when a roll counts successes. In total mode the roll
still runs and still shows its total. The sender also gets a private system message such as
"This roll adds up its dice, so these parts were ignored: e, rs. They only count when a roll counts
successes." Other players do not see it. A message with several rolls gets one such message.

A roll that counts successes ignores arithmetic and functions. The sender gets a private system message
such as "This roll counts successes, so these parts were ignored: +." It names each operator or function
the roll holds, once. A message that holds both kinds of roll gets one message with both sentences.
