interface InputProps {
  value: string;
  onChange: (v: string) => void;
  label: string;
  placeholder?: string;
  type?: string;
}

export const Input = ({ value, onChange, label, placeholder, type = 'text' }: InputProps) => (
  <label className="block">
    <span className="block mb-1.5 font-medium">{label}</span>
    <input type={type} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className="field" />
  </label>
);
