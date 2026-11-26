package performance

import (
	"errors"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const (
	Weight     = "weight"
	Commission = "commission"
	maxCents   = 999_999_999_999
	maxBps     = 10_000
)

type RuleScope struct {
	Kind         string `json:"kind"`
	Name         string `json:"name"`
	Principal    string `json:"principal"`
	CaseType     string `json:"caseType"`
	Placement    string `json:"placement"`
	PlacementSub string `json:"placementSub"`
}

type RuleSettings struct {
	Weight     *int32              `json:"weight,omitempty"`
	Commission *CommissionSettings `json:"commission,omitempty"`
}

type CommissionSettings struct {
	TierBy   string            `json:"tierBy"`
	Cycle    string            `json:"cycle"`
	CapCents *int64            `json:"capCents"`
	Tiers    []CommissionTier  `json:"tiers"`
	Shares   []CommissionShare `json:"shares"`
}

type CommissionTier struct {
	Threshold int64 `json:"threshold"`
	RateBps   int32 `json:"rateBps"`
}

type CommissionShare struct {
	Employee string `json:"employee"`
	ShareBps int32  `json:"shareBps"`
}

type DraftInput struct {
	EffectiveOn string       `json:"effectiveOn"`
	Enabled     *bool        `json:"enabled"`
	Settings    RuleSettings `json:"settings"`
}

func RuleKind(value string) bool {
	return value == Weight || value == Commission
}

func (scope *RuleScope) Normalize() error {
	if !RuleKind(scope.Kind) {
		return errors.New("请选择规则类型")
	}
	for _, value := range []*string{&scope.Name, &scope.Principal, &scope.CaseType, &scope.Placement, &scope.PlacementSub} {
		*value = strings.TrimSpace(*value)
		if utf8.RuneCountInString(*value) > 80 || strings.ContainsFunc(*value, unicode.IsControl) {
			return errors.New("规则名称及范围字段最多 80 个字符")
		}
	}
	if scope.Name == "" {
		return errors.New("请填写规则名称")
	}
	if scope.Kind == Weight && (scope.Principal == "" || scope.CaseType == "" || scope.Placement == "") {
		return errors.New("权重规则需要委托方、业务类型和手别")
	}
	if scope.PlacementSub != "" && scope.Placement == "" {
		return errors.New("填写手别子项前请选择手别")
	}

	subitems := strings.FieldsFunc(scope.PlacementSub, func(r rune) bool { return r == ';' || r == '；' })
	for i := range subitems {
		subitems[i] = strings.TrimSpace(subitems[i])
	}
	subitems = slices.DeleteFunc(subitems, func(value string) bool { return value == "" })
	slices.Sort(subitems)
	scope.PlacementSub = strings.Join(slices.Compact(subitems), ";")
	return nil
}

func ParseRuleDate(value string) (time.Time, error) {
	date, err := time.Parse(time.DateOnly, value)
	if err != nil || date.Year() < 1900 {
		return time.Time{}, errors.New("请输入有效的生效日期")
	}
	return date, nil
}

func (draft DraftInput) Validate(kind string) (time.Time, error) {
	date, err := ParseRuleDate(draft.EffectiveOn)
	if err != nil {
		return date, err
	}
	if draft.Enabled == nil {
		return date, errors.New("请选择启用或停用")
	}
	settings := draft.Settings
	if kind == Weight {
		if settings.Weight == nil || *settings.Weight < 0 || *settings.Weight > 100 || settings.Commission != nil {
			return date, errors.New("权重必须是 0 至 100 的整数")
		}
		return date, nil
	}
	if settings.Weight != nil || settings.Commission == nil {
		return date, errors.New("请填写佣金规则")
	}
	return date, settings.Commission.validate()
}

func (config CommissionSettings) validate() error {
	thresholdMax := int64(maxCents)
	switch config.TierBy {
	case "recoveryRate":
		thresholdMax = maxBps
	case "recoveredAmount":
	default:
		return errors.New("请选择阶梯指标")
	}
	if config.Cycle != "monthly" && config.Cycle != "quarterly" {
		return errors.New("请选择发放周期")
	}
	if config.CapCents != nil && (*config.CapCents < 1 || *config.CapCents > maxCents) {
		return errors.New("请输入有效的佣金封顶金额")
	}
	if len(config.Tiers) == 0 || len(config.Tiers) > 20 || len(config.Shares) > 50 {
		return errors.New("请填写 1 至 20 档阶梯，人员分成最多 50 行")
	}
	previous := int64(-1)
	for _, tier := range config.Tiers {
		if tier.Threshold <= previous || tier.Threshold > thresholdMax || tier.RateBps < 0 || tier.RateBps > maxBps {
			return errors.New("阶梯起点须从低到高且不重复，佣金比例须为 0% 至 100%")
		}
		previous = tier.Threshold
	}

	employees := make(map[string]bool, len(config.Shares))
	var total int32
	for _, share := range config.Shares {
		if share.Employee == "" || employees[share.Employee] || share.ShareBps < 1 || share.ShareBps > maxBps {
			return errors.New("人员不可重复，分成须大于 0% 且不超过 100%")
		}
		employees[share.Employee] = true
		total += share.ShareBps
	}
	if total > maxBps {
		return errors.New("人员分成合计不得超过 100%")
	}
	return nil
}
