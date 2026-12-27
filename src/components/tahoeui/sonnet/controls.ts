/**
 * Tahoe UI 实验：Sonnet 各处的按钮、图标按钮、输入框直接用 Tahoe 组件（批量替换自 .btn / .ib / .tinput）。
 * 整个应用已经在一个 Tahoe 范围里（main.tsx），所以这里不需要再包容器。
 */
export { Button as TButton } from "../ui/button";
export { Input as TInput } from "../ui/input";
export { Textarea as TTextarea } from "../ui/textarea";
