'use client';

import { useState, useEffect } from 'react';
import { motion } from 'framer-motion';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Eye, EyeOff, Mail, Lock, User, Phone, ArrowRight, Loader2, Building2, Briefcase, CheckCircle2, Bus, Car } from 'lucide-react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { CustomerPersona, savePersonaForEmail, useAuthStore } from '@/store/auth';
import { apiClient } from '@/lib/api';
import { cn } from '@/lib/utils';

const schema = z.object({
  firstName: z.string().min(2, 'First name required'),
  lastName: z.string().min(2, 'Last name required'),
  email: z.string().email('Valid email required'),
  phone: z.string().optional(),
  password: z.string().min(8, 'At least 8 characters'),
  confirmPassword: z.string(),
  role: z.enum(['CUSTOMER', 'COMPANY_OWNER', 'INSURANCE_AGENT', 'BUS_OPERATOR']),
  agreeToTerms: z.boolean().refine((v) => v, 'You must agree to the terms'),
}).refine((d) => d.password === d.confirmPassword, {
  message: 'Passwords do not match',
  path: ['confirmPassword'],
});

type FormData = z.infer<typeof schema>;

export default function RegisterPage() {
  const router = useRouter();
  const { setAuth } = useAuthStore();
  const [showPassword, setShowPassword] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState('');
  const [partnerOrg, setPartnerOrg] = useState<'ZIMNAT' | 'ZIMRA'>('ZIMNAT');
  const [customerPersona, setCustomerPersona] = useState<CustomerPersona>('PASSENGER');
  const [pendingApprovalMsg, setPendingApprovalMsg] = useState<string | null>(null);

  const { register, handleSubmit, watch, setValue, formState: { errors } } = useForm<FormData>({
    resolver: zodResolver(schema),
    defaultValues: { role: 'CUSTOMER', agreeToTerms: false },
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const from = new URLSearchParams(window.location.search).get('from');
    if (from === 'import-cover' || from === 'valuation') {
      setCustomerPersona('IMPORTER');
    } else if (from === 'buses') {
      setCustomerPersona('PASSENGER');
    }
  }, []);

  const selectedRole = watch('role');

  const onSubmit = async (data: FormData) => {
    setIsLoading(true);
    setError('');
    setPendingApprovalMsg(null);
    try {
      const res = await apiClient.post('/auth/register', {
        firstName: data.firstName,
        lastName: data.lastName,
        email: data.email,
        phone: data.phone,
        password: data.password,
        role: data.role,
        ...(data.role === 'INSURANCE_AGENT' ? { partnerOrg } : {}),
        ...(data.role === 'BUS_OPERATOR' ? { partnerOrg: 'Partner Bus Operator' } : {}),
      });
      const payload = res.data.data;
      if (payload?.pendingVerification || !payload?.accessToken) {
        setPendingApprovalMsg(
          res.data?.message ||
            'Your Insurer Partner account is awaiting Famba Admin approval. You will be notified once activated.'
        );
        return;
      }

      const { user, accessToken } = payload;
      const enrichedUser =
        user.role === 'CUSTOMER' ? { ...user, customerPersona } : user;
      if (user.role === 'CUSTOMER') {
        savePersonaForEmail(user.email, customerPersona);
      }
      setAuth(enrichedUser, accessToken);
      if (user.role === 'COMPANY_OWNER') {
        router.push('/company/register');
      } else if (user.role === 'CUSTOMER' && customerPersona === 'PASSENGER') {
        router.push('/buses');
      } else if (user.role === 'CUSTOMER' && customerPersona === 'IMPORTER') {
        router.push('/import-cover');
      } else {
        router.push('/dashboard');
      }
    } catch (err: any) {
      setError(err.response?.data?.message || 'Failed to create account. Please try again.');
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex bg-[#FAFCFB] text-[#0B192C]">
      {/* LEFT: Branding panel */}
      <div className="hidden lg:flex lg:w-5/12 relative overflow-hidden bg-gradient-to-br from-[#008767] to-[#0B192C]">
        <img
          src="https://images.unsplash.com/photo-1549317661-bd32c8ce0db2?w=1000&h=1200&fit=crop"
          alt="Famba Zimbabwe mobility"
          className="absolute inset-0 w-full h-full object-cover opacity-20 mix-blend-overlay"
        />
        <div className="relative z-10 flex flex-col justify-between p-12 w-full text-white">
          <Link href="/" className="inline-block group">
            <img src="/logo.jpeg" alt="Famba" className="h-11 w-auto object-contain bg-white/95 p-1.5 rounded-2xl shadow-md transition-transform group-hover:scale-105" />
          </Link>

          <div>
            <span className="text-xs font-extrabold uppercase tracking-widest text-emerald-300 bg-white/10 px-3 py-1 rounded-full border border-white/20 mb-4 inline-block">
              Famba Zimbabwe Network
            </span>
            <h2 className="font-display text-3xl font-extrabold text-white mb-4 leading-tight">
              Join Zimbabwe&apos;s Smartest Mobility Ecosystem
            </h2>
            <div className="space-y-3">
              {[
                'Verified vehicles, buses & workshops',
                'ZIMRA-benchmarked digital valuations',
                '24/7 Roadside and WhatsApp assistance',
              ].map((txt) => (
                <p key={txt} className="text-sm flex items-center gap-2 text-emerald-100 font-medium">
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> {txt}
                </p>
              ))}
            </div>
          </div>

          <p className="text-xs text-emerald-200/70">
            © {new Date().getFullYear()} Famba Technologies Ltd. Powered by KUNAKA TECH.
          </p>
        </div>
      </div>

      {/* RIGHT: Form */}
      <div className="flex-1 flex items-center justify-center p-6 sm:p-12 overflow-y-auto">
        <motion.div
          initial={{ opacity: 0, x: 20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ duration: 0.4 }}
          className="w-full max-w-lg py-8"
        >
          {/* Mobile logo */}
          <Link href="/" className="inline-block mb-6 lg:hidden">
            <img src="/logo.jpeg" alt="Famba" className="h-10 w-auto object-contain" />
          </Link>

          <h1 className="font-display text-3xl font-extrabold mb-1.5 text-[#0B192C]">Create Account</h1>
          <p className="text-xs sm:text-sm mb-8 text-slate-500 font-semibold">
            Already registered?{' '}
            <Link href="/auth/login" className="text-[#008767] font-bold hover:underline">
              Sign in
            </Link>
          </p>

          {/* Role & Persona selector (BUS_CONDUCTOR is excluded — created by Bus Operators only) */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mb-6">
            {[
              { id: 'PASSENGER', role: 'CUSTOMER' as const, persona: 'PASSENGER' as const, label: 'Bus Passenger', icon: User, desc: 'Bus Tickets & Travel' },
              { id: 'IMPORTER', role: 'CUSTOMER' as const, persona: 'IMPORTER' as const, label: 'Car Importer', icon: Car, desc: 'Import Cover & Valuation' },
              { id: 'BUS_OPERATOR', role: 'BUS_OPERATOR' as const, label: 'Bus Company', icon: Bus, desc: 'Routes & Schedules' },
              { id: 'COMPANY_OWNER', role: 'COMPANY_OWNER' as const, label: 'Car Dealership', icon: Building2, desc: 'Transit CRM & Fleet' },
              { id: 'INSURANCE_AGENT', role: 'INSURANCE_AGENT' as const, label: 'Insurer / Partner', icon: Briefcase, desc: 'Zimnat / ZIMRA Portal' },
            ].map((opt) => {
              const isSelected =
                opt.role === 'CUSTOMER'
                  ? selectedRole === 'CUSTOMER' && customerPersona === opt.persona
                  : selectedRole === opt.role;
              return (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setValue('role', opt.role);
                  if (opt.persona) setCustomerPersona(opt.persona);
                }}
                className={cn(
                  'text-left p-3 rounded-2xl border transition-all',
                  isSelected
                    ? 'bg-[#E6F4F1] border-[#B2E3D8] shadow-sm'
                    : 'bg-white border-slate-200 hover:border-slate-300'
                )}
              >
                <div
                  className={cn(
                    'w-8 h-8 rounded-xl flex items-center justify-center mb-2',
                    isSelected
                      ? 'bg-[#008767] text-white'
                      : 'bg-slate-100 text-slate-500'
                  )}
                >
                  <opt.icon className="h-4 w-4" />
                </div>
                <p className={cn('font-bold text-xs mb-0.5', isSelected ? 'text-[#008767]' : 'text-[#0B192C]')}>
                  {opt.label}
                </p>
                <p className="text-[11px] text-slate-500">{opt.desc}</p>
              </button>
              );
            })}
          </div>

          {selectedRole === 'BUS_OPERATOR' && (
            <div className="mb-6 p-4 rounded-2xl bg-[#E6F4F1]/70 border border-[#B2E3D8] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-extrabold text-[#008767]">Bus Operator Verification Required</p>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-[#008767] border border-[#B2E3D8]">
                  Partner Portal
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Bus company accounts are activated by a Famba Administrator. Once approved, you can manage buses, dynamic multi-stop routes, recurring schedules, and create scoped Conductor scanner logins.
              </p>
            </div>
          )}

          {selectedRole === 'INSURANCE_AGENT' && (
            <div className="mb-6 p-4 rounded-2xl bg-[#E6F4F1]/70 border border-[#B2E3D8] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-extrabold text-[#008767]">Partner Organization Verification Required</p>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-white text-[#008767] border border-[#B2E3D8]">
                  Scoped Portal
                </span>
              </div>
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Insurer partner accounts only access scoped underwriting & policy queues and require Famba Admin approval before sign-in.
              </p>
              <div className="grid grid-cols-2 gap-2 pt-1">
                {(['ZIMNAT', 'ZIMRA'] as const).map((org) => (
                  <button
                    key={org}
                    type="button"
                    onClick={() => setPartnerOrg(org)}
                    className={cn(
                      'py-2 px-3 rounded-xl text-xs font-bold border transition',
                      partnerOrg === org
                        ? 'bg-[#008767] text-white border-[#008767]'
                        : 'bg-white text-slate-700 border-slate-200 hover:border-[#008767]'
                    )}
                  >
                    {org === 'ZIMNAT' ? 'Zimnat Insurance' : 'ZIMRA Customs'}
                  </button>
                ))}
              </div>
            </div>
          )}

          {pendingApprovalMsg ? (
            <div className="p-6 rounded-2xl bg-[#E6F4F1] border border-[#B2E3D8] text-center space-y-4">
              <CheckCircle2 className="w-10 h-10 text-[#008767] mx-auto" />
              <div>
                <h2 className="font-display text-lg font-extrabold text-[#0B192C]">Partner Application Submitted</h2>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{pendingApprovalMsg}</p>
              </div>
              <Link
                href="/auth/login"
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#008767] text-white text-xs font-bold hover:bg-[#007358] transition"
              >
                Return to Sign In <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          ) : (
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            {/* Name row */}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-bold uppercase tracking-wide mb-1.5 block text-slate-600">First name</label>
                <div className="relative">
                  <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    {...register('firstName')}
                    className="w-full pl-10 pr-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-[#0B192C] focus:outline-none focus:ring-2 focus:ring-[#008767] focus:bg-white transition"
                    placeholder="John"
                  />
                </div>
                {errors.firstName && <p className="text-xs mt-1 text-red-500 font-semibold">{errors.firstName.message}</p>}
              </div>

              <div>
                <label className="text-xs font-bold uppercase tracking-wide mb-1.5 block text-slate-600">Last name</label>
                <div className="relative">
                  <User className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                  <input
                    {...register('lastName')}
                    className="w-full pl-10 pr-3 py-2.5 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-[#0B192C] focus:outline-none focus:ring-2 focus:ring-[#008767] focus:bg-white transition"
                    placeholder="Moyo"
                  />
                </div>
                {errors.lastName && <p className="text-xs mt-1 text-red-500 font-semibold">{errors.lastName.message}</p>}
              </div>
            </div>

            {/* Email */}
            <div>
              <label className="text-xs font-bold uppercase tracking-wide mb-1.5 block text-slate-600">Email address</label>
              <div className="relative">
                <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  {...register('email')}
                  type="email"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-[#0B192C] focus:outline-none focus:ring-2 focus:ring-[#008767] focus:bg-white transition"
                  placeholder="you@example.com"
                />
              </div>
              {errors.email && <p className="text-xs mt-1 text-red-500 font-semibold">{errors.email.message}</p>}
            </div>

            {/* Phone */}
            <div>
              <label className="text-xs font-bold uppercase tracking-wide mb-1.5 block text-slate-600">Phone (optional)</label>
              <div className="relative">
                <Phone className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  {...register('phone')}
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-[#0B192C] focus:outline-none focus:ring-2 focus:ring-[#008767] focus:bg-white transition"
                  placeholder="+263 77 000 0000"
                />
              </div>
            </div>

            {/* Password */}
            <div>
              <label className="text-xs font-bold uppercase tracking-wide mb-1.5 block text-slate-600">Password</label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  {...register('password')}
                  type={showPassword ? 'text' : 'password'}
                  className="w-full pl-10 pr-10 py-2.5 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-[#0B192C] focus:outline-none focus:ring-2 focus:ring-[#008767] focus:bg-white transition"
                  placeholder="At least 8 characters"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
              {errors.password && <p className="text-xs mt-1 text-red-500 font-semibold">{errors.password.message}</p>}
            </div>

            {/* Confirm password */}
            <div>
              <label className="text-xs font-bold uppercase tracking-wide mb-1.5 block text-slate-600">Confirm password</label>
              <div className="relative">
                <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
                <input
                  {...register('confirmPassword')}
                  type="password"
                  className="w-full pl-10 pr-4 py-2.5 rounded-xl border border-slate-300 bg-slate-50 text-xs font-semibold text-[#0B192C] focus:outline-none focus:ring-2 focus:ring-[#008767] focus:bg-white transition"
                  placeholder="Repeat password"
                />
              </div>
              {errors.confirmPassword && <p className="text-xs mt-1 text-red-500 font-semibold">{errors.confirmPassword.message}</p>}
            </div>

            {/* Terms checkbox */}
            <label className="flex items-start gap-3 cursor-pointer pt-1">
              <input {...register('agreeToTerms')} type="checkbox" className="mt-1 h-4 w-4 rounded text-[#008767] focus:ring-[#008767] border-slate-300" />
              <span className="text-xs text-slate-600 leading-relaxed">
                I agree to Famba Zimbabwe&apos;s{' '}
                <Link href="/terms" className="text-[#008767] font-bold hover:underline">Terms of Service</Link>
                {' '}and{' '}
                <Link href="/privacy" className="text-[#008767] font-bold hover:underline">Privacy Policy</Link>.
              </span>
            </label>
            {errors.agreeToTerms && <p className="text-xs text-red-500 font-semibold">{errors.agreeToTerms.message}</p>}

            {/* Error */}
            {error && (
              <div className="p-3.5 rounded-xl text-xs font-semibold bg-red-50 border border-red-200 text-red-600">
                {error}
              </div>
            )}

            {/* Submit */}
            <button
              type="submit"
              disabled={isLoading}
              className="w-full py-3.5 rounded-xl bg-[#008767] hover:bg-[#007358] text-white font-extrabold text-sm shadow-md transition flex items-center justify-center gap-2 mt-4"
            >
              {isLoading ? <Loader2 className="h-5 w-5 animate-spin" /> : <>Create Account <ArrowRight className="h-4 w-4" /></>}
            </button>
          </form>
          )}
        </motion.div>
      </div>
    </div>
  );
}
